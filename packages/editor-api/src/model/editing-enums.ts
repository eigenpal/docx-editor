/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

/** Locations used by Office.js-shaped insertion calls. Each call validates its allowed subset. @public */
export enum InsertLocation {
  replace = 'Replace',
  start = 'Start',
  end = 'End',
  before = 'Before',
  after = 'After',
}

/**
 * Which part of an object a `getRange` call answers. Each call validates its allowed subset;
 * `Range.getRange` supports `Whole`, `Content`, `Start`, and `End`.
 *
 * @public
 */
export enum RangeLocation {
  whole = 'Whole',
  start = 'Start',
  end = 'End',
  before = 'Before',
  after = 'After',
  content = 'Content',
}

/**
 * Which version of tracked text `getReviewedText` reads: as if every pending revision were
 * rejected (`Original`) or accepted (`Current`).
 *
 * @public
 */
export enum ChangeTrackingVersion {
  original = 'Original',
  current = 'Current',
}

/** Paragraph alignment vocabulary. Mixed and unknown are read states, not authoring modes. @public */
export enum Alignment {
  mixed = 'Mixed',
  unknown = 'Unknown',
  left = 'Left',
  centered = 'Centered',
  right = 'Right',
  justified = 'Justified',
}

/** Physical page orientation. @public */
export enum PageOrientation {
  portrait = 'Portrait',
  landscape = 'Landscape',
}

/**
 * How a section starts relative to the one before it, in the Office.js spelling. A write supports
 * `NewPage` and `Continuous`; the other kinds read back but are refused with `NotSupported`.
 * @public
 */
export enum SectionStart {
  continuous = 'Continuous',
  newColumn = 'NewColumn',
  newPage = 'NewPage',
  evenPage = 'EvenPage',
  oddPage = 'OddPage',
}

/** Tracking policy vocabulary. Unsupported policies fail explicitly at sync. @public */
export enum ChangeTrackingMode {
  off = 'Off',
  trackAll = 'TrackAll',
  trackMineOnly = 'TrackMineOnly',
}

/** Vertical placement of content within a table cell. Mixed cannot be authored. @public */
export enum VerticalAlignment {
  mixed = 'Mixed',
  top = 'Top',
  center = 'Center',
  bottom = 'Bottom',
}

/** Office.js break vocabulary; enum presence does not imply support for every break kind. @public */
export enum BreakType {
  line = 'Line',
  page = 'Page',
  next = 'Next',
  sectionNext = 'SectionNext',
  sectionContinuous = 'SectionContinuous',
  sectionEven = 'SectionEven',
  sectionOdd = 'SectionOdd',
}

/** Content-control kinds, including the read subtypes that insertion does not accept. @public */
export enum ContentControlType {
  unknown = 'Unknown',
  richText = 'RichText',
  plainText = 'PlainText',
  picture = 'Picture',
  buildingBlockGallery = 'BuildingBlockGallery',
  checkBox = 'CheckBox',
  comboBox = 'ComboBox',
  datePicker = 'DatePicker',
  dropDownList = 'DropDownList',
  group = 'Group',
  repeatingSection = 'RepeatingSection',
  plainTextInline = 'PlainTextInline',
  plainTextParagraph = 'PlainTextParagraph',
  richTextInline = 'RichTextInline',
  richTextParagraphs = 'RichTextParagraphs',
  richTextTable = 'RichTextTable',
  richTextTableCell = 'RichTextTableCell',
  richTextTableRow = 'RichTextTableRow',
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

/**
 * Where a document compare puts its result. Only `CompareTargetCurrent` is supported: the
 * revisions go into the document the call is made on.
 *
 * @public
 */
export enum CompareTarget {
  compareTargetCurrent = 'CompareTargetCurrent',
  compareTargetNew = 'CompareTargetNew',
  compareTargetSelected = 'CompareTargetSelected',
}

/**
 * Options of `Document.compareFromBase64`.
 *
 * Supported: `authorName`, `compareTarget` (`CompareTargetCurrent` only), `detectFormatChanges`,
 * and `removeDateAndTime`. `addToRecentFiles` and `ignoreAllComparisonWarnings` are accepted
 * and have no effect: there is no recent-files list and no warning prompt. `true` for
 * `removePersonalInformation` refuses with `NotSupported`.
 *
 * @public
 */
export interface DocumentCompareOptions {
  /** Accepted; there is no recent-files list. Default `true`. */
  addToRecentFiles?: boolean;
  /** Author of the revisions. Default: the revised document's author, else `Comparison`. */
  authorName?: string;
  /** Where the result goes. Default and only supported value: `CompareTargetCurrent`. */
  compareTarget?:
    CompareTarget | 'CompareTargetCurrent' | 'CompareTargetNew' | 'CompareTargetSelected';
  /** Record formatting differences as revisions. Default `true`. */
  detectFormatChanges?: boolean;
  /** Accepted; there is no warning prompt. Default `false`. */
  ignoreAllComparisonWarnings?: boolean;
  /** Write the revisions without dates. Default `false`. */
  removeDateAndTime?: boolean;
  /** `true` refuses with `NotSupported`. Default `false`. */
  removePersonalInformation?: boolean;
}
