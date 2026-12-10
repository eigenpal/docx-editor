/**
 * DocxEditor's own public Office.js-compatibility interfaces.
 *
 * DocxEditor owns every type declared here. Names and call-shape
 * compatibility deliberately mirror the Office.js API
 * subset frozen in `compat/manifest.json` / `compat/reference/word.reference.json`
 * (renamed `Word` -> `DocxEditor`, per the task-1 brief), but nothing here is
 * vendored, copied, or generated from `@types/office-js` — it is
 * hand-authored, declaration-only (no runtime behavior; the proxy runtime
 * and automation host that back these types are a later task), and
 * organized however this repository chooses to organize it.
 *
 * `packages/editor-api/scripts/generate-conformance.mjs` reads this file
 * *read-only*, as the authored side of the conformance comparison. It never
 * writes to this file, and this file must never be (re)generated from the
 * reference fixture — that would silently turn "DocxEditor owns its types"
 * into "upstream declarations, renamed".
 *
 * WHAT IS HERE IS WHAT WORKS. This file is an inventory of the implemented
 * subset, not a roadmap: a member whose engine backing does not exist is
 * de-selected from `compat/manifest.json` with a specific reason and removed
 * from here, rather than declared and left to fail. That is why the formatting
 * values appear on `Paragraph` but there is no `ParagraphFormat`, why `Font`
 * declares five members and not `highlightColor`, why `Bookmark` declares
 * `name`/`range`/`select` and not the document-wide `start`/`end` offsets, and
 * why a `Comment`'s body is readable and not assignable, and why
 * `ContentControl` declares eight members: the control's own `id` and `subtype`
 * ARE implemented, but not in upstream's types — the id as a string, because
 * `w:id` is optional and repeatable and no number can say "the file wrote
 * none", and the subtype in the schema's own vocabulary rather than the upstream UI
 * enum. Neither would survive the exact-shape comparison, so both are recorded
 * omissions and the object model publishes them under its own names.
 *
 * A NULL A DECLARATION CANNOT SAY. `Font#bold`, `Paragraph#alignment` and
 * `#style` are declared with upstream's own non-nullable types, and the runtime
 * answers `null` (or `'Mixed'`/`'Unknown'` for alignment) where the characters
 * or paragraphs read disagree, or where nothing authors the value. Upstream
 * declares and behaves the same way; widening the declarations would make them
 * stop matching the reference they are measured against.
 *
 * Two support types exist purely to give a small number of return/parameter
 * positions — or, for `ClientRequestContext`, the batch callback parameter
 * every source-compat fixture actually calls — a name, with zero runtime
 * footprint (a plain string-literal union type and a declaration-only base
 * class): the *runtime* enum objects and the real queuing/flush behavior
 * Office.js ships alongside these are proxy-runtime plumbing, out of scope for
 * this task:
 *   - `SelectionMode`: Word.js's own declarations offer this position as two
 *     overloads — one keyed on an enum type, one on the equivalent
 *     string-literal union — so a same-named type must exist for the
 *     enum-typed overload to type-check at all.
 *   - `ClientRequestContext`: the generic, host-agnostic base type that
 *     `ClientObject#context` returns upstream (`Word.RequestContext`
 *     extends it, adding `document`). Upstream's own `sync` is generic and
 *     pass-through (`sync<T>(passThroughValue?: T): Promise<T>`) — batching
 *     semantics that are this task's proxy-runtime successor's job (Task 3),
 *     not this contract-freeze task's. Rather than selecting and exactly
 *     matching that shape, this file independently authors a deliberately
 *     simplified, declaration-only `sync(): Promise<void>` — the
 *     zero-argument call every real Office.js sample actually makes — purely
 *     so representative source-compat fixtures in `compat/fixtures/` can end
 *     a batch with `await context.sync()`, same as real Office.js samples
 *     do. See the `OfficeExtension.ClientRequestContext#sync` entry in
 *     `compat/manifest.json`'s `omissions`: this member is intentionally
 *     *not* selected for exact conformance against the reference, precisely
 *     because it is a deliberate simplification, not a faithful mirror.
 *   - `ChangeTrackingVersion`: the same two-overload shape as `SelectionMode`,
 *     for `Range#getReviewedText` and `Paragraph#getReviewedText`.
 *   - `ClientResult`: the box a queued method such as `Range#getBookmarks`
 *     returns, declared with its `value` only so the selected members that
 *     return one can be compared against the reference.
 */
export declare namespace DocxEditor {
  export type SelectionMode = 'Select' | 'Start' | 'End';

  /**
   * Which header or footer of a section.
   *
   * A named type for the same reason `SelectionMode` is one: upstream offers the position as two
   * overloads, one keyed on an enum type and one on the equivalent string-literal union, so a
   * same-named type has to exist for the enum-typed overload to type-check at all.
   */
  export type HeaderFooterType = 'Primary' | 'FirstPage' | 'EvenPages';

  /**
   * Which version of tracked text `getReviewedText` reads. A named type for the same reason
   * `SelectionMode` is one: upstream offers the position as an enum overload and a
   * string-literal overload.
   */
  export type ChangeTrackingVersion = 'Original' | 'Current';

  /** Base request-context handle; see the file header for why only `sync` is declared here. */
  export class ClientRequestContext {
    sync(): Promise<void>;
  }

  // ---------------------------------------------------------------------
  // core: RequestContext, ClientObject, Document, Body, Range, Paragraph
  // ---------------------------------------------------------------------

  export class RequestContext extends ClientRequestContext {
    readonly document: Document;
  }

  export class ClientObject {
    context: ClientRequestContext;
    isNullObject: boolean;
  }

  /** A value a queued method answers, readable after the next `sync()`. */
  export class ClientResult<T> {
    readonly value: T;
  }

  /** Document information categories. Only DocumentProperties removal is supported. @public */
  export enum RemoveDocInfoType {
    all = 'All',
    atMentions = 'AtMentions',
    commentReactions = 'CommentReactions',
    comments = 'Comments',
    contentType = 'ContentType',
    documentIntelligence = 'DocumentIntelligence',
    documentManagementPolicy = 'DocumentManagementPolicy',
    documentProperties = 'DocumentProperties',
    documentServerProperties = 'DocumentServerProperties',
    documentTasks = 'DocumentTasks',
    documentWorkspace = 'DocumentWorkspace',
    emailHeader = 'EmailHeader',
    inkAnnotations = 'InkAnnotations',
    removePersonalInformation = 'RemovePersonalInformation',
    revisions = 'Revisions',
    routingSlip = 'RoutingSlip',
    sendForReview = 'SendForReview',
    taskpaneWebExtensions = 'TaskpaneWebExtensions',
    template = 'Template',
    versions = 'Versions',
  }

  /** Where a compare writes its result. Only CompareTargetCurrent is supported. @public */
  export enum CompareTarget {
    compareTargetCurrent = 'CompareTargetCurrent',
    compareTargetNew = 'CompareTargetNew',
    compareTargetSelected = 'CompareTargetSelected',
  }

  /** Options of a document compare. @public */
  export interface DocumentCompareOptions {
    addToRecentFiles?: boolean;
    authorName?: string;
    compareTarget?:
      CompareTarget | 'CompareTargetCurrent' | 'CompareTargetNew' | 'CompareTargetSelected';
    detectFormatChanges?: boolean;
    ignoreAllComparisonWarnings?: boolean;
    removeDateAndTime?: boolean;
    removePersonalInformation?: boolean;
  }

  export class Document {
    changeTrackingMode: 'Off' | 'TrackAll' | 'TrackMineOnly';
    autoHyphenation: boolean;
    consecutiveHyphensLimit: number;
    hyphenateCaps: boolean;
    hyphenationZone: number;
    compare(filePath: string, documentCompareOptions?: DocumentCompareOptions): void;
    compareFromBase64(base64File: string, documentCompareOptions?: DocumentCompareOptions): void;
    readonly properties: DocumentProperties;
    removeDocumentInformation(removeDocInfoType: RemoveDocInfoType): void;
    removeDocumentInformation(
      removeDocInfoType:
        | 'Comments'
        | 'Revisions'
        | 'Versions'
        | 'RemovePersonalInformation'
        | 'EmailHeader'
        | 'RoutingSlip'
        | 'SendForReview'
        | 'DocumentProperties'
        | 'Template'
        | 'DocumentWorkspace'
        | 'InkAnnotations'
        | 'DocumentServerProperties'
        | 'DocumentManagementPolicy'
        | 'ContentType'
        | 'TaskpaneWebExtensions'
        | 'AtMentions'
        | 'DocumentTasks'
        | 'DocumentIntelligence'
        | 'CommentReactions'
        | 'All'
    ): void;
    readonly body: Body;
    readonly comments: CommentCollection;
    readonly contentControls: ContentControlCollection;
    readonly paragraphs: ParagraphCollection;
    readonly revisions: RevisionCollection;
    readonly sections: SectionCollection;
    readonly tablesOfContents: TableOfContentsCollection;
    deleteBookmark(name: string): void;
    getBookmarkRange(name: string): Range;
    getBookmarkRangeOrNullObject(name: string): Range;
    getStyles(): StyleCollection;
    getAnnotationById(id: string): Annotation;
  }

  export class DocumentProperties {
    readonly lastAuthor: string;
    author: string;
    title: string;
    subject: string;
    keywords: string;
    comments: string;
    category: string;
  }

  export class Body {
    readonly footnotes: NoteItemCollection;
    readonly endnotes: NoteItemCollection;
    readonly contentControls: ContentControlCollection;
    readonly font: Font;
    readonly lists: ListCollection;
    readonly paragraphs: ParagraphCollection;
    style: string;
    readonly text: string;
    clear(): void;
    getComments(): CommentCollection;
    insertParagraph(paragraphText: string, insertLocation: 'Start' | 'End'): Paragraph;
    insertText(text: string, insertLocation: 'Replace' | 'Start' | 'End'): Range;
    insertFileFromBase64(base64File: string, insertLocation: 'Replace' | 'Start' | 'End'): Range;
    search(searchText: string, searchOptions?: SearchOptions): RangeCollection;
  }

  // `start` and `end` are deliberately ABSENT. Upstream declares them as document-wide character
  // offsets; DocxEditor addresses every position as a paragraph identity plus a UTF-16 offset in
  // that paragraph, which is the vocabulary its ops validate against, and it maintains no
  // document-wide counter for a range to report. Declaring the members and never implementing them
  // would make this file a roadmap rather than an inventory. The recorded reasons are the
  // `Word.Range#start` / `Word.Range#end` entries in `compat/manifest.json`'s omissions.
  export class Range extends ClientObject {
    clear(): void;
    delete(): void;
    readonly bookmarks: BookmarkCollection;
    readonly contentControls: ContentControlCollection;
    readonly font: Font;
    hyperlink: string;
    languageId:
      | 'Afrikaans'
      | 'Albanian'
      | 'Amharic'
      | 'Arabic'
      | 'ArabicAlgeria'
      | 'ArabicBahrain'
      | 'ArabicEgypt'
      | 'ArabicIraq'
      | 'ArabicJordan'
      | 'ArabicKuwait'
      | 'ArabicLebanon'
      | 'ArabicLibya'
      | 'ArabicMorocco'
      | 'ArabicOman'
      | 'ArabicQatar'
      | 'ArabicSyria'
      | 'ArabicTunisia'
      | 'ArabicUAE'
      | 'ArabicYemen'
      | 'Armenian'
      | 'Assamese'
      | 'AzeriCyrillic'
      | 'AzeriLatin'
      | 'Basque'
      | 'BelgianDutch'
      | 'BelgianFrench'
      | 'Bengali'
      | 'Bulgarian'
      | 'Burmese'
      | 'Belarusian'
      | 'Catalan'
      | 'Cherokee'
      | 'ChineseHongKongSAR'
      | 'ChineseMacaoSAR'
      | 'ChineseSingapore'
      | 'Croatian'
      | 'Czech'
      | 'Danish'
      | 'Divehi'
      | 'Dutch'
      | 'Edo'
      | 'EnglishAUS'
      | 'EnglishBelize'
      | 'EnglishCanadian'
      | 'EnglishCaribbean'
      | 'EnglishIndonesia'
      | 'EnglishIreland'
      | 'EnglishJamaica'
      | 'EnglishNewZealand'
      | 'EnglishPhilippines'
      | 'EnglishSouthAfrica'
      | 'EnglishTrinidadTobago'
      | 'EnglishUK'
      | 'EnglishUS'
      | 'EnglishZimbabwe'
      | 'Estonian'
      | 'Faeroese'
      | 'Filipino'
      | 'Finnish'
      | 'French'
      | 'FrenchCameroon'
      | 'FrenchCanadian'
      | 'FrenchCongoDRC'
      | 'FrenchCotedIvoire'
      | 'FrenchHaiti'
      | 'FrenchLuxembourg'
      | 'FrenchMali'
      | 'FrenchMonaco'
      | 'FrenchMorocco'
      | 'FrenchReunion'
      | 'FrenchSenegal'
      | 'FrenchWestIndies'
      | 'FrisianNetherlands'
      | 'Fulfulde'
      | 'GaelicIreland'
      | 'GaelicScotland'
      | 'Galician'
      | 'Georgian'
      | 'German'
      | 'GermanAustria'
      | 'GermanLiechtenstein'
      | 'GermanLuxembourg'
      | 'Greek'
      | 'Guarani'
      | 'Gujarati'
      | 'Hausa'
      | 'Hawaiian'
      | 'Hebrew'
      | 'Hindi'
      | 'Hungarian'
      | 'Ibibio'
      | 'Icelandic'
      | 'Igbo'
      | 'Indonesian'
      | 'Inuktitut'
      | 'Italian'
      | 'Japanese'
      | 'Kannada'
      | 'Kanuri'
      | 'Kashmiri'
      | 'Kazakh'
      | 'Khmer'
      | 'Kirghiz'
      | 'Konkani'
      | 'Korean'
      | 'Kyrgyz'
      | 'LanguageNone'
      | 'Lao'
      | 'Latin'
      | 'Latvian'
      | 'Lithuanian'
      | 'MacedonianFYROM'
      | 'Malayalam'
      | 'MalayBruneiDarussalam'
      | 'Malaysian'
      | 'Maltese'
      | 'Manipuri'
      | 'Marathi'
      | 'MexicanSpanish'
      | 'Mongolian'
      | 'Nepali'
      | 'NoProofing'
      | 'NorwegianBokmol'
      | 'NorwegianNynorsk'
      | 'Oriya'
      | 'Oromo'
      | 'Pashto'
      | 'Persian'
      | 'Polish'
      | 'Portuguese'
      | 'PortugueseBrazil'
      | 'Punjabi'
      | 'RhaetoRomanic'
      | 'Romanian'
      | 'RomanianMoldova'
      | 'Russian'
      | 'RussianMoldova'
      | 'SamiLappish'
      | 'Sanskrit'
      | 'SerbianCyrillic'
      | 'SerbianLatin'
      | 'Sesotho'
      | 'SimplifiedChinese'
      | 'Sindhi'
      | 'SindhiPakistan'
      | 'Sinhalese'
      | 'Slovak'
      | 'Slovenian'
      | 'Somali'
      | 'Sorbian'
      | 'Spanish'
      | 'SpanishArgentina'
      | 'SpanishBolivia'
      | 'SpanishChile'
      | 'SpanishColombia'
      | 'SpanishCostaRica'
      | 'SpanishDominicanRepublic'
      | 'SpanishEcuador'
      | 'SpanishElSalvador'
      | 'SpanishGuatemala'
      | 'SpanishHonduras'
      | 'SpanishModernSort'
      | 'SpanishNicaragua'
      | 'SpanishPanama'
      | 'SpanishParaguay'
      | 'SpanishPeru'
      | 'SpanishPuertoRico'
      | 'SpanishUruguay'
      | 'SpanishVenezuela'
      | 'Sutu'
      | 'Swahili'
      | 'Swedish'
      | 'SwedishFinland'
      | 'SwissFrench'
      | 'SwissGerman'
      | 'SwissItalian'
      | 'Syriac'
      | 'Tajik'
      | 'Tamazight'
      | 'TamazightLatin'
      | 'Tamil'
      | 'Tatar'
      | 'Telugu'
      | 'Thai'
      | 'Tibetan'
      | 'TigrignaEritrea'
      | 'TigrignaEthiopic'
      | 'TraditionalChinese'
      | 'Tsonga'
      | 'Tswana'
      | 'Turkish'
      | 'Turkmen'
      | 'Ukrainian'
      | 'Urdu'
      | 'UzbekCyrillic'
      | 'UzbekLatin'
      | 'Venda'
      | 'Vietnamese'
      | 'Welsh'
      | 'Xhosa'
      | 'Yi'
      | 'Yiddish'
      | 'Yoruba'
      | 'Zulu';
    readonly paragraphs: ParagraphCollection;
    readonly revisions: RevisionCollection;
    style: string;
    readonly text: string;
    expandTo(range: Range): Range;
    getBookmarks(includeHidden?: boolean, includeAdjacent?: boolean): ClientResult<string[]>;
    getRange(rangeLocation?: 'Whole' | 'Start' | 'End' | 'After' | 'Content'): Range;
    getReviewedText(changeTrackingVersion?: ChangeTrackingVersion): ClientResult<string>;
    getReviewedText(changeTrackingVersion?: 'Original' | 'Current'): ClientResult<string>;
    getTextRanges(endingMarks: string[], trimSpacing?: boolean): RangeCollection;
    insertBookmark(name: string): void;
    insertComment(commentText: string): Comment;
    insertParagraph(paragraphText: string, insertLocation: 'Before' | 'After'): Paragraph;
    insertText(
      text: string,
      insertLocation: 'Replace' | 'Start' | 'End' | 'Before' | 'After'
    ): Range;
    search(searchText: string, searchOptions?: SearchOptions): RangeCollection;
    select(selectionMode?: SelectionMode): void;
    select(selectionMode?: 'Select' | 'Start' | 'End'): void;
  }

  export class Paragraph {
    alignment: 'Mixed' | 'Unknown' | 'Left' | 'Centered' | 'Right' | 'Justified';
    readonly borders: BorderUniversalCollection;
    readonly contentControls: ContentControlCollection;
    firstLineIndent: number;
    readonly font: Font;
    leftIndent: number;
    lineSpacing: number;
    readonly list: List;
    readonly listItem: ListItem;
    rightIndent: number;
    spaceAfter: number;
    spaceBefore: number;
    style: string;
    readonly text: string;
    clear(): void;
    delete(): void;
    getReviewedText(changeTrackingVersion?: ChangeTrackingVersion): ClientResult<string>;
    getReviewedText(changeTrackingVersion?: 'Original' | 'Current'): ClientResult<string>;
    getAnnotations(): AnnotationCollection;
    getTextRanges(endingMarks: string[], trimSpacing?: boolean): RangeCollection;
    insertAnnotations(annotations: AnnotationSet): ClientResult<string[]>;
    insertParagraph(paragraphText: string, insertLocation: 'Before' | 'After'): Paragraph;
    insertText(text: string, insertLocation: 'Replace' | 'Start' | 'End'): Range;
    search(searchText: string, searchOptions?: SearchOptions): RangeCollection;
    split(delimiters: string[], trimDelimiters?: boolean, trimSpacing?: boolean): RangeCollection;
  }

  // ---------------------------------------------------------------------
  // collectionsAndSearch
  // ---------------------------------------------------------------------

  export class ParagraphCollection {
    readonly items: Paragraph[];
    getFirst(): Paragraph;
    getLast(): Paragraph;
  }

  export class RangeCollection {
    readonly items: Range[];
    getFirst(): Range;
  }

  export class SearchOptions {
    ignorePunct: boolean;
    ignoreSpace: boolean;
    matchCase: boolean;
    matchWholeWord: boolean;
    matchWildcards: boolean;
  }

  // ---------------------------------------------------------------------
  // fontAndParagraphFormatting
  // ---------------------------------------------------------------------

  export class Font {
    bold: boolean;
    color: string;
    italic: boolean;
    name: string;
    size: number;
  }

  // Five items in a fixed order: top, left, bottom, right, then the border between paragraphs.
  // `applyPageBordersToAllSections`, `artStyle`, `artWidth`, and `set` are recorded omissions.
  export class BorderUniversalCollection {
    readonly items: BorderUniversal[];
  }

  export class BorderUniversal {
    color: string;
    colorIndex:
      | 'Auto'
      | 'Black'
      | 'Blue'
      | 'Turquoise'
      | 'BrightGreen'
      | 'Pink'
      | 'Red'
      | 'Yellow'
      | 'White'
      | 'DarkBlue'
      | 'Teal'
      | 'Green'
      | 'Violet'
      | 'DarkRed'
      | 'DarkYellow'
      | 'Gray50'
      | 'Gray25'
      | 'ClassicRed'
      | 'ClassicBlue'
      | 'ByAuthor';
    readonly inside: boolean;
    isVisible: boolean;
    lineStyle:
      | 'None'
      | 'Single'
      | 'Dot'
      | 'DashSmallGap'
      | 'DashLargeGap'
      | 'DashDot'
      | 'DashDotDot'
      | 'Double'
      | 'Triple'
      | 'ThinThickSmallGap'
      | 'ThickThinSmallGap'
      | 'ThinThickThinSmallGap'
      | 'ThinThickMedGap'
      | 'ThickThinMedGap'
      | 'ThinThickThinMedGap'
      | 'ThinThickLargeGap'
      | 'ThickThinLargeGap'
      | 'ThinThickThinLargeGap'
      | 'SingleWavy'
      | 'DoubleWavy'
      | 'DashDotStroked'
      | 'Emboss3D'
      | 'Engrave3D'
      | 'Outset'
      | 'Inset';
    lineWidth:
      'Pt025' | 'Pt050' | 'Pt075' | 'Pt100' | 'Pt150' | 'Pt225' | 'Pt300' | 'Pt450' | 'Pt600';
  }

  // ---------------------------------------------------------------------
  // listsAndNumbering
  // ---------------------------------------------------------------------

  // `Before`/`After` insert at the list's own first and last position, the same places `Start` and
  // `End` name: a list is a set of paragraphs rather than a region of the story, so a position
  // outside it is a position in the story, which `Paragraph#insertParagraph` addresses. The
  // divergence is recorded in `compat/manifest.json`.
  export class List {
    readonly id: number;
    readonly paragraphs: ParagraphCollection;
    getLevelParagraphs(level: number): ParagraphCollection;
    insertParagraph(
      paragraphText: string,
      insertLocation: 'Start' | 'End' | 'Before' | 'After'
    ): Paragraph;
  }

  export class ListCollection {
    readonly items: List[];
    getById(id: number): List;
    getFirst(): List;
  }

  // `listString` and `siblingIndex` are deliberately ABSENT: both are the marker a page shows, which
  // the layout engine computes from numbering.xml as it paints. See `compat/manifest.json`.
  export class ListItem {
    level: number;
  }

  // ---------------------------------------------------------------------
  // bookmarks
  // ---------------------------------------------------------------------

  // `start` and `end` are deliberately ABSENT: they are the document-wide character offsets
  // already de-selected on `Range`. See `compat/manifest.json`.
  export class Bookmark {
    readonly name: string;
    readonly range: Range;
    delete(): void;
    select(): void;
  }

  export class BookmarkCollection {
    readonly items: Bookmark[];
  }

  // ---------------------------------------------------------------------
  // tablesOfContents
  // ---------------------------------------------------------------------

  // The switch reads are implemented but not declared: upstream declares them writable, and
  // every write refuses. `add` and `markTocEntry` refuse. See `compat/manifest.json`.
  export class TableOfContents {
    readonly range: Range;
    delete(): void;
    updatePageNumbers(): void;
  }

  export class TableOfContentsCollection {
    readonly items: TableOfContents[];
  }

  // ---------------------------------------------------------------------
  // sectionsAndStories
  // ---------------------------------------------------------------------

  export class Section {
    readonly body: Body;
    readonly pageSetup: PageSetup;
    getFooter(type: HeaderFooterType): Body;
    getFooter(type: 'Primary' | 'FirstPage' | 'EvenPages'): Body;
    getHeader(type: HeaderFooterType): Body;
    getHeader(type: 'Primary' | 'FirstPage' | 'EvenPages'): Body;
    getNext(): Section;
  }

  export class SectionCollection {
    readonly items: Section[];
    getFirst(): Section;
  }

  export class PageSetup {
    bottomMargin: number;
    leftMargin: number;
    orientation: 'Portrait' | 'Landscape';
    pageHeight: number;
    pageWidth: number;
    rightMargin: number;
    sectionStart: 'Continuous' | 'NewColumn' | 'NewPage' | 'EvenPage' | 'OddPage';
    topMargin: number;
  }

  export class NoteItem {
    readonly body: Body;
    readonly type: 'Footnote' | 'Endnote';
    delete(): void;
    getNext(): NoteItem;
  }

  export class NoteItemCollection {
    readonly items: NoteItem[];
    getFirst(): NoteItem;
  }

  // ---------------------------------------------------------------------
  // commentsAndRevisions
  // ---------------------------------------------------------------------

  // Author email remains unsupported. The standard content property reads and edits body text.
  export class Comment {
    content: string;
    readonly authorName: string;
    readonly creationDate: Date;
    readonly id: string;
    readonly replies: CommentReplyCollection;
    resolved: boolean;
    delete(): void;
    getRange(): Range;
    reply(replyText: string): CommentReply;
  }

  export class CommentCollection {
    readonly items: Comment[];
    getFirst(): Comment;
  }

  export class CommentReply {
    content: string;
    readonly authorName: string;
    readonly creationDate: Date;
    readonly id: string;
    delete(): void;
  }

  export class CommentReplyCollection {
    readonly items: CommentReply[];
    getFirst(): CommentReply;
  }

  // The whole upstream vocabulary is declared. Seven members occur as published objects; structural
  // cards whose exact Office.js subtype this API cannot name are omitted from `items`.
  // Collection-wide decisions still resolve every store-resolvable revision. See
  // `compat/manifest.json`.
  export class Revision {
    readonly author: string;
    readonly date: Date;
    readonly range: Range;
    readonly type:
      | 'None'
      | 'Insert'
      | 'Delete'
      | 'Property'
      | 'ParagraphNumber'
      | 'DisplayField'
      | 'Reconcile'
      | 'Conflict'
      | 'Style'
      | 'Replace'
      | 'ParagraphProperty'
      | 'TableProperty'
      | 'SectionProperty'
      | 'StyleDefinition'
      | 'MovedFrom'
      | 'MovedTo'
      | 'CellInsertion'
      | 'CellDeletion'
      | 'CellMerge'
      | 'CellSplit'
      | 'ConflictInsert'
      | 'ConflictDelete';
    accept(): void;
    reject(): void;
  }

  export class RevisionCollection {
    readonly items: Revision[];
    acceptAll(): void;
    rejectAll(): void;
  }

  // ---------------------------------------------------------------------
  // contentControls
  // ---------------------------------------------------------------------

  export class ContentControl {
    cannotDelete: boolean;
    cannotEdit: boolean;
    readonly contentControls: ContentControlCollection;
    readonly paragraphs: ParagraphCollection;
    tag: string;
    readonly text: string;
    title: string;
    delete(keepContent: boolean): void;
    getRange(rangeLocation?: 'Whole' | 'Start' | 'End' | 'Before' | 'After' | 'Content'): Range;
    insertText(text: string, insertLocation: 'Replace' | 'Start' | 'End'): Range;
  }

  export class ContentControlCollection {
    readonly items: ContentControl[];
    getById(id: number): ContentControl;
  }

  // ---------------------------------------------------------------------
  // top-level entry point
  // ---------------------------------------------------------------------

  export function run<T>(batch: (context: RequestContext) => Promise<T>): Promise<T>;
  export function run<T>(
    object: ClientObject,
    batch: (context: RequestContext) => Promise<T>
  ): Promise<T>;
  export function run<T>(
    objects: ClientObject[],
    batch: (context: RequestContext) => Promise<T>
  ): Promise<T>;

  // ---------------------------------------------------------------------
  // styles: read-only listing of the defined styles
  // ---------------------------------------------------------------------

  export class Style extends ClientObject {
    // Assignable upstream; the runtime publishes these read-only (see the divergences).
    baseStyle: string;
    nextParagraphStyle: string;
    priority: number;
    quickStyle: boolean;
    unhideWhenUsed: boolean;
    visibility: boolean;
    readonly builtIn: boolean;
    readonly linked: boolean;
    readonly nameLocal: string;
    readonly type: 'Character' | 'List' | 'Paragraph' | 'Table';
  }

  export class StyleCollection {
    readonly items: Style[];
    getByNameOrNullObject(name: string): Style;
    getCount(): ClientResult<number>;
  }

  // ---------------------------------------------------------------------
  // proofingAnnotations
  // ---------------------------------------------------------------------

  // Annotations are runtime view state: never saved, never shared with collaborators. The three
  // popup resource ids are declared with the upstream type; only an empty string is accepted.
  // The annotation and paragraph events are recorded omissions: the runtime has no event model.
  export interface AnnotationSet {
    critiques: Critique[];
  }

  export interface Critique {
    colorScheme: 'Red' | 'Green' | 'Blue' | 'Lavender' | 'Berry';
    length: number;
    popupOptions?: CritiquePopupOptions;
    start: number;
  }

  export interface CritiquePopupOptions {
    brandingTextResourceId: string;
    subtitleResourceId: string;
    suggestions: string[];
    titleResourceId: string;
  }

  export class Annotation extends ClientObject {
    readonly critiqueAnnotation: CritiqueAnnotation;
    readonly id: string;
    readonly state: 'Created' | 'Accepted' | 'Rejected';
    delete(): void;
  }

  export class AnnotationCollection {
    readonly items: Annotation[];
    getFirst(): Annotation;
    getFirstOrNullObject(): Annotation;
  }

  export class CritiqueAnnotation {
    readonly critique: Critique;
    readonly range: Range;
    accept(): void;
    reject(): void;
  }
}
