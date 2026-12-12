/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The object model, as a consumer sees it.
//
// Every type here is reached FROM a request context rather than constructed: `context.document` is
// the only entry, and each object hands out the next. The classes are exported so that a consumer
// can name them in their own signatures — `function summarize(body: Body)` — not so that anyone can
// build one, which is why every constructor is private.

export { Body } from './body.ts';
export { Bookmark, BookmarkCollection } from './bookmarks.ts';
export { TableOfContents, TableOfContentsCollection } from './tables-of-contents.ts';
export { ParagraphCollection, RangeCollection } from './collections.ts';
export {
  ContentControl,
  ContentControlCollection,
  type ContentControlLockState,
  type ContentControlSubtype,
  type ContentControlValue,
} from './content-controls.ts';
export { Document } from './document.ts';
export { DocumentProperties } from './document-properties.ts';
export { Font, UnderlineType } from './font.ts';
export { LanguageId, type LanguageIdLiteral } from './language-id.ts';
export {
  BorderUniversal,
  BorderUniversalCollection,
  type BorderUniversalUpdateData,
  type UpdateOptions,
} from './borders.ts';
export { BorderLineStyle, ColorIndex, LineWidth } from './border-enums.ts';
export { PageBorderArt } from './page-border-art.ts';
export { List, ListCollection, ListItem, ListBullet, ListNumbering } from './lists.ts';
export { NoteItem, NoteItemCollection, type NoteItemType } from './notes.ts';
export {
  Comment,
  CommentCollection,
  CommentReply,
  CommentReplyCollection,
  Revision,
  RevisionCollection,
  type RevisionType,
  type RevisionBatchResult,
  type RevisionBatchEntry,
  type RevisionBatchSkipReason,
  type RevisionAuthorEntry,
  type RevisionAuthorSelection,
  type RevisionAuthorOptions,
  type RevisionAuthorResult,
  type RevisionAuthorSkipReason,
} from './review.ts';
export { PageSetup, Section, SectionCollection, type HeaderFooterType } from './sections.ts';
export { Style, StyleCollection, StyleType } from './styles.ts';
export type {
  BesideLocation,
  BodyInsertParagraphLocation,
  BodyInsertTextLocation,
  ParagraphInsertTextLocation,
  RangeInsertTextLocation,
  SelectionMode,
} from './locations.ts';
export {
  Paragraph,
  type ParagraphAlignment,
  type ParagraphLineSpacingRule,
  type ParagraphReadingOrder,
} from './paragraph.ts';
export { Range } from './range.ts';
export { Annotation, AnnotationCollection, CritiqueAnnotation } from './annotations.ts';
export {
  AnnotationState,
  CritiqueColorScheme,
  type AnnotationSet,
  type Critique,
  type CritiquePopupOptions,
} from './annotation-input.ts';
export {
  getReviewItemRange,
  getReviewItemRangeOrNullObject,
  getReviewItemRevisions,
} from './review-items.ts';
export type { SearchOptions } from './search-options.ts';

export {
  Table,
  TableRow,
  TableCell,
  TableCollection,
  TableRowCollection,
  TableCellCollection,
} from './tables.ts';

export { InlinePicture, InlinePictureCollection } from './pictures.ts';
export { Shape, ShapeCollection, ShapeType } from './shapes.ts';
export { ShapeFill, ShapeFillType } from './shape-fill.ts';

export { Field, FieldCollection } from './fields.ts';
export { FieldType, type FieldTypeLiteral } from './field-types.ts';

export {
  RemoveDocInfoType,
  CompareTarget,
  type DocumentCompareOptions,
  InsertLocation,
  Alignment,
  PageOrientation,
  SectionStart,
  ChangeTrackingMode,
  ChangeTrackingVersion,
  RangeLocation,
  VerticalAlignment,
  BreakType,
  ContentControlType,
} from './editing-enums.ts';
