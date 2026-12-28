/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// One paragraph: what it says, what it is, and the ways this slice changes it.
//
// IDENTITY IS THE DOCUMENT'S OWN. `uniqueLocalId` is the `w14:paraId` the part carries — the value
// files store, and the one `commentsExtended.xml` and coauthoring merges already anchor to —
// never a position in a collection. Deleting the paragraph above this one does not change it, which
// is the whole point: an agent that read a document, thought about it, and now wants to write to
// "the paragraph I was looking at" cannot express that with an index. A paragraph the file gave
// none gets one deterministically when the document is opened, so the same bytes always answer the
// same identities and saving writes them into the file.
//
// It is NOT a member of the frozen compatibility subset; the recorded reason is in
// `compat/manifest.json`'s omissions.
//
// A STRUCTURAL EDIT OWNS ITS PARAGRAPH FOR THE BATCH. `delete()`, `split()` and `insertParagraph()`
// change what offsets in this paragraph mean, so a second call in the same `sync()` that also
// touches it is refused with `ConflictingChanges` rather than planned against coordinates that have
// stopped describing it. Two syncs get both edits, each exactly as asked.

import { ShapeCollection } from './shapes.ts';
import { ContentControlCollection } from './content-controls.ts';
import { InsertLocation, Alignment, ChangeTrackingVersion } from './editing-enums.ts';
import {
  ObjectPath,
  fail,
  hydratedApplied,
  hydratedHandle,
  hydratedParagraphFormat,
  hydratedSpan,
  hydratedText,
  type AutomationHandle,
  type ObjectAddress,
  type RequestContext,
  type ResolvedLoadOptions,
} from '../runtime/model-support.ts';
import { RangeCollection, type PromisedItem } from './collections.ts';
import { List, ListItem } from './lists.ts';
import { requireStyleName, spanRefOf } from './addressing.ts';
import { Table, tableInsertion } from './tables.ts';
import { Font } from './font.ts';
import { BorderUniversalCollection, type BorderEdge, type BorderWritableField } from './borders.ts';
import {
  besideLocation,
  insertableText,
  insertableTextWithBreaks,
  paragraphTextLocation,
} from './locations.ts';
import { ModelObject } from './model-object.ts';
import { Range } from './range.ts';
import { searchOptions as readSearchOptions, type SearchOptions } from './search-options.ts';
import { optionalFlag, reviewedTextVersion, textRangeMarks } from './text-ranges.ts';
import { clientResult, type ClientResult } from '../runtime/client-result.ts';
import { AnnotationCollection, insertAnnotations } from './annotations.ts';
import type { AnnotationSet } from './annotation-input.ts';

/** Most delimiters one `split` may name. The host applies its own cap as well. */
const MAX_DELIMITERS = 16;

/** Widest line spacing a write may author, in points: the host refuses anything past 31680 twips. */
const MAX_LINE_SPACING = 1584;

/** Paragraph alignment values readable and writable through this object model. */
export type ParagraphAlignment =
  Alignment | 'Mixed' | 'Unknown' | 'Left' | 'Centered' | 'Right' | 'Justified';

/**
 * A paragraph's base direction, as {@link Paragraph.readingOrder} reads and writes it.
 *
 * @public
 */
export type ParagraphReadingOrder = 'LeftToRight' | 'RightToLeft';

/**
 * How a paragraph's line spacing is measured, as {@link Paragraph.lineSpacingRule} reads and
 * writes it.
 *
 * @public
 */
export type ParagraphLineSpacingRule =
  'Single' | 'OnePointFive' | 'Double' | 'AtLeast' | 'Exactly' | 'Multiple';

const LINE_SPACING_RULES: ReadonlySet<unknown> = new Set([
  'Single',
  'OnePointFive',
  'Double',
  'AtLeast',
  'Exactly',
  'Multiple',
]);

/**
 * One paragraph: what it says, what it is, and the ways it can be changed.
 *
 * Identity is the document's own. {@link Paragraph.uniqueLocalId} is the `w14:paraId` the file
 * carries — the value files store, and the one `commentsExtended.xml` and coauthoring merges
 * already anchor to — never a position in a collection. Deleting the paragraph above this one
 * does not change it, which is the point: an agent that read a document, thought about it, and
 * now wants to write to "the paragraph I was looking at" cannot express that with an index. A
 * paragraph the file gave no id gets one deterministically at open, so the same bytes always
 * answer the same identities and saving writes them back.
 *
 * A structural edit owns its paragraph for the batch: `delete()`, `split()` and
 * `insertParagraph()` change what offsets mean, so a second call in the same `sync()` that also
 * touches this paragraph is refused with `ConflictingChanges` rather than planned against
 * coordinates that have stopped describing it. Two syncs get both edits, each exactly as asked.
 *
 * @public
 */
export class Paragraph extends ModelObject implements PromisedItem {
  #font: Font | undefined;
  #borders: BorderUniversalCollection | undefined;
  #shapes: ShapeCollection | undefined;
  #list: List | undefined;
  #listItem: ListItem | undefined;
  #format: Record<string, unknown> | undefined;
  #contentControls: ContentControlCollection | undefined;

  /** @internal A paragraph a read has already named. */
  static at(context: RequestContext, label: string, address: ObjectAddress): Paragraph {
    if (address.kind !== 'handle') fail({ code: 'InvalidObjectPath', target: label });
    return new Paragraph(context, ObjectPath.of(label, address.handle), false);
  }

  /** @internal A paragraph a queued operation will name, or report as nothing. */
  static promised(context: RequestContext, label: string, nullable: boolean): Paragraph {
    return new Paragraph(context, ObjectPath.pending(label), nullable);
  }

  private constructor(context: RequestContext, path: ObjectPath, nullable: boolean) {
    super(context, path, { nullable });
  }

  /** @internal Bind this object to the address the owning read answered. */
  hydrateAddress(address: ObjectAddress): void {
    if (address.kind === 'handle') this.path.resolveTo(address.handle);
    else this.path.resolveNull();
  }

  /** @internal Settle as the null object: the read found nothing to name. */
  hydrateNull(): void {
    this.path.resolveNull();
  }

  /** This paragraph's text. Readable after `load('text')` and a `sync()`. */
  get text(): string {
    return this.loadedProperty<string>('text');
  }

  /**
   * The content controls in this paragraph, in document order, at any nesting depth.
   *
   * Includes every inline control in the paragraph and a block control that holds it. Load
   * `items/cannotEdit`, `items/tag`, and `items/text` before you plan edits, and keep each locked
   * control as one unit.
   */
  get contentControls(): ContentControlCollection {
    this.requireUsablePath();
    this.#contentControls ??= ContentControlCollection.of(
      this.context,
      `${this.path.label}.contentControls`,
      this.path,
      () => ({ span: { paragraph: this.#handle() } })
    );
    return this.#contentControls;
  }

  /**
   * The document's own identity for this paragraph.
   *
   * Stable across edits elsewhere in the document and across a save and reopen, because it is
   * written into the file rather than worked out from where the paragraph sits.
   */
  get uniqueLocalId(): string {
    return this.loadedProperty<string>('uniqueLocalId');
  }

  /**
   * The paragraph style, by the name a reader sees in the styles gallery.
   *
   * A read answers the style's `nameLocal` as the styles part writes it, such as `heading 1`, and
   * any name read writes back to the same style. `null` where the document names none, where the
   * paragraph's style has the same name as an earlier paragraph style (assigning that name applies
   * the earlier style), and where its name is one a write refuses, such as a blank name. A name it does
   * not already define is refused rather than created; list the defined names with
   * `context.document.getStyles()` and assign the `nameLocal` of a style whose `type` is
   * `Paragraph`. A refused name rejects the sync with `InvalidArgument`, and
   * `debugInfo.innerError.code` is `edit.style-not-defined` (or `edit.no-styles-defined` when the
   * document has no styles part). To apply a built-in style by its enum value, as
   * `styleBuiltIn` does elsewhere, find its name with `getStyles()` and assign it here. The write
   * rides the same `w:pPr` rewrite the alignment and indent members do — so applying a style and
   * adjusting a spacing in one sync is one write rather than a refusal.
   */
  get style(): string {
    return this.loadedProperty<string>('style');
  }

  set style(value: string) {
    this.#authorFormat('style', requireStyleName(value, `${this.path.label}.style`));
  }

  /** Floating and inline shapes in this paragraph, such as text boxes and pictures. */
  get shapes(): ShapeCollection {
    this.#shapes ??= ShapeCollection.of(
      this.context,
      `${this.path.label}.shapes`,
      this.path,
      'paragraph'
    );
    return this.#shapes;
  }

  /** The character formatting of this paragraph's characters, and of its paragraph mark. */
  get font(): Font {
    this.#font ??= Font.of(this.context, `${this.path.label}.font`, this.path, 'paragraph');
    return this.#font;
  }

  /**
   * The paragraph's borders. `items` holds five borders in a fixed order: `0` top, `1` left,
   * `2` bottom, `3` right, and `4` the border between paragraphs.
   *
   * Reads return the borders the paragraph shows, including ones its style supplies. Load
   * `items` and sync before you write. Border writes apply in the order you make them and join
   * this paragraph's other formatting writes in the same sync. With change tracking on, they are
   * recorded as one paragraph property revision.
   */
  get borders(): BorderUniversalCollection {
    this.#borders ??= BorderUniversalCollection.of(
      this.context,
      `${this.path.label}.borders`,
      this.path,
      () => this.#handle(),
      (edge, field, value) => this.#authorBorder(edge, field, value)
    );
    return this.#borders;
  }

  /**
   * How the paragraph's lines are aligned, or `Unknown` where it authors no alignment.
   *
   * `Unknown` rather than `Left`: a paragraph that states nothing may still be centred by its
   * style, and naming a side would be a claim about the cascade this lane does not resolve.
   */
  get alignment(): ParagraphAlignment {
    return this.loadedProperty<ParagraphAlignment>('alignment');
  }

  set alignment(value: ParagraphAlignment) {
    this.#authorFormat('alignment', requireAlignment(value, `${this.path.label}.alignment`));
  }

  /**
   * The direction the paragraph reads in: `LeftToRight` or `RightToLeft`.
   *
   * A DocxEditor addition: Office.js has no paragraph direction member. The values follow
   * `Word.SectionDirection`. The read resolves the paragraph's own `w:bidi`, then its style, its
   * list level, an enclosing cell's table style, and the document defaults, as the page shows them.
   *
   * A write changes nothing when the paragraph already reads that way. Otherwise it removes the
   * paragraph's own direction when that alone set the other one, or states the asked direction,
   * which also overrides a style. The write keeps `alignment` as authored: in a right-to-left
   * paragraph, `Left` and `Right` name the start and end edges. With change tracking on, a write
   * that changes the direction is recorded as a paragraph formatting revision.
   *
   * @docxEditorExtension
   */
  get readingOrder(): ParagraphReadingOrder {
    return this.loadedProperty<ParagraphReadingOrder>('readingOrder');
  }

  set readingOrder(value: ParagraphReadingOrder) {
    this.#authorFormat(
      'readingOrder',
      requireReadingOrder(value, `${this.path.label}.readingOrder`)
    );
  }

  /** Points. Negative for a hanging indent — the first line starting left of the rest. */
  get firstLineIndent(): number {
    return this.loadedProperty<number>('firstLineIndent');
  }

  set firstLineIndent(value: number) {
    this.#authorFormat(
      'firstLineIndent',
      requirePoints(value, `${this.path.label}.firstLineIndent`)
    );
  }

  /** Points. */
  get leftIndent(): number {
    return this.loadedProperty<number>('leftIndent');
  }

  set leftIndent(value: number) {
    this.#authorFormat('leftIndent', requirePoints(value, `${this.path.label}.leftIndent`));
  }

  /** Points. */
  get rightIndent(): number {
    return this.loadedProperty<number>('rightIndent');
  }

  set rightIndent(value: number) {
    this.#authorFormat('rightIndent', requirePoints(value, `${this.path.label}.rightIndent`));
  }

  /**
   * Line spacing in points, from 0.05 to 1584.
   *
   * A read returns the spacing in force, including spacing the style supplies, so it pairs with
   * {@link Paragraph.lineSpacingRule}. A write keeps the rule in force; set `lineSpacingRule` to
   * change it. Under the `Exactly` and `AtLeast` rules the value is the line height. Under the
   * other rules 12 points is one line, so `18` on a single-spaced paragraph gives 1.5 lines.
   * Writing the spacing the paragraph already shows adds no formatting.
   */
  get lineSpacing(): number {
    return this.loadedProperty<number>('lineSpacing');
  }

  set lineSpacing(value: number) {
    const target = `${this.path.label}.lineSpacing`;
    const points = requirePoints(value, target);
    // Stored in twentieths of a point, so a value that rounds to 0 is refused here, not at sync.
    if (!(Math.round(points * 20) >= 1 && points <= MAX_LINE_SPACING))
      fail({ code: 'InvalidArgument', target });
    this.#authorFormat('lineSpacing', points);
  }

  /**
   * How the line spacing is measured: `Single`, `OnePointFive`, `Double`, `AtLeast`, `Exactly`,
   * or `Multiple`.
   *
   * A DocxEditor addition: Office.js has no line spacing rule member. The read resolves the
   * paragraph's own spacing, then its style, as the page shows it. `Single`, `OnePointFive`, and
   * `Double` also set the spacing to 12, 18, or 24 points. The other rules keep the points in
   * force, so `Exactly` on a 1.5-line paragraph gives exactly 18 points. `Multiple` at 12, 18, or
   * 24 points reads back as `Single`, `OnePointFive`, or `Double`. When `lineSpacingRule` and
   * `lineSpacing` share a sync, the rule applies first. Writing the rule the paragraph already
   * shows adds no formatting. With change tracking on, a write is recorded as a paragraph
   * property revision.
   *
   * @docxEditorExtension
   */
  get lineSpacingRule(): ParagraphLineSpacingRule {
    return this.loadedProperty<ParagraphLineSpacingRule>('lineSpacingRule');
  }

  set lineSpacingRule(value: ParagraphLineSpacingRule) {
    const target = `${this.path.label}.lineSpacingRule`;
    if (!LINE_SPACING_RULES.has(value)) fail({ code: 'InvalidArgument', target });
    this.#authorFormat('lineSpacingRule', value);
  }

  /** Points above the paragraph. */
  get spaceBefore(): number {
    return this.loadedProperty<number>('spaceBefore');
  }

  set spaceBefore(value: number) {
    this.#authorFormat('spaceBefore', requirePoints(value, `${this.path.label}.spaceBefore`));
  }

  /** Points below the paragraph. */
  get spaceAfter(): number {
    return this.loadedProperty<number>('spaceAfter');
  }

  set spaceAfter(value: number) {
    this.#authorFormat('spaceAfter', requirePoints(value, `${this.path.label}.spaceAfter`));
  }

  /**
   * The list this paragraph is in.
   *
   * A paragraph in NO list refuses the batch (`InvalidArgument`), the way upstream's own accessor
   * throws: a list a paragraph is not in has no members to answer, and a null object here would
   * make "not numbered" indistinguishable from "numbered by a list this document has lost".
   */
  get list(): List {
    this.#list ??= this.#listAt(`${this.path.label}.list`);
    return this.#list;
  }

  /** Address this paragraph's content or an endpoint. Sync before using the returned range. */
  getRange(
    rangeLocation: 'Whole' | 'Content' | 'Start' | 'End' | 'Before' | 'After' = 'Whole'
  ): Range {
    const target = `${this.path.label}.getRange`;
    if (!['Whole', 'Content', 'Start', 'End', 'Before', 'After'].includes(rangeLocation))
      fail({ code: 'InvalidArgument', target });
    const found = Range.promised(this.context, target, false);
    this.read(
      target,
      () => ({ op: 'getRange', span: { paragraph: this.#handle() }, location: rangeLocation }),
      (value) => {
        found.hydrateAddress({ kind: 'span', span: hydratedSpan(value, target) });
      }
    );
    return found;
  }

  /**
   * Every occurrence of `searchText` in this paragraph, as ranges, in reading order.
   *
   * Takes the same options as `Body.search`. You can search a paragraph from `getFirst()` in the
   * same `context.sync()` that finds it.
   */
  search(searchText: string, searchOptions?: SearchOptions): RangeCollection {
    const target = `${this.path.label}.search`;
    if (typeof searchText !== 'string') fail({ code: 'InvalidArgument', target });
    const selected = readSearchOptions(searchOptions, target);
    this.requireUsablePath();
    return RangeCollection.of(this.context, target, this.path, () => ({
      op: 'search',
      scope: { paragraph: this.#handle() },
      text: searchText,
      options: {
        ...(selected ?? {}),
        projection: this.revisionTextView(),
      },
    }));
  }

  /**
   * Split this paragraph into ranges that each end after one of `endingMarks`, such as `[' ']`
   * for words. Takes the same arguments and follows the same rules as `Range.getTextRanges`.
   *
   * @example
   * ```ts
   * const words = paragraph.getTextRanges([' '], true);
   * words.load('items/text');
   * await context.sync();
   * ```
   */
  getTextRanges(endingMarks: string[], trimSpacing?: boolean): RangeCollection {
    const target = `${this.path.label}.getTextRanges`;
    const marks = textRangeMarks(endingMarks, target);
    const trim = optionalFlag(trimSpacing, target);
    this.requireUsablePath();
    return RangeCollection.of(this.context, target, this.path, () => ({
      op: 'getTextRanges',
      scope: { paragraph: this.#handle() },
      endingMarks: marks,
      ...(trim ? { trimSpacing: true } : {}),
      projection: this.revisionTextView(),
    }));
  }

  /**
   * This paragraph's text as if every pending tracked change were accepted (`Current`, the
   * default) or rejected (`Original`). The document does not change.
   *
   * After tracked edits, `text` reads both the deleted and the inserted words. Read
   * `getReviewedText('Current')` to check the proposed result before the next edit.
   */
  getReviewedText(changeTrackingVersion?: ChangeTrackingVersion): ClientResult<string>;
  /**
   * This paragraph's text as if every pending tracked change were accepted (`Current`, the
   * default) or rejected (`Original`). The document does not change.
   */
  getReviewedText(changeTrackingVersion?: 'Original' | 'Current'): ClientResult<string>;
  getReviewedText(
    changeTrackingVersion?: ChangeTrackingVersion | 'Original' | 'Current'
  ): ClientResult<string> {
    const target = `${this.path.label}.getReviewedText`;
    const version = reviewedTextVersion(changeTrackingVersion, target);
    this.requireUsablePath();
    const { result, fill } = clientResult<string>(target);
    this.read(
      target,
      () => ({ op: 'getReviewedText', span: { paragraph: this.#handle() }, version }),
      (value) => fill(hydratedText(value, target))
    );
    return result;
  }

  /**
   * Mark proofing issues in this paragraph. Answers the new annotation ids, in critique order.
   *
   * `start` and `length` count in this paragraph's `text`. Annotations are view state: they are
   * not saved, not shared with collaborators, and gone when the runtime is disposed. The
   * browser runtime paints them; a server runtime keeps them as data. A critique past the end
   * of the text refuses with `InvalidArgument`.
   *
   * @example
   * ```ts
   * const ids = paragraph.insertAnnotations({
   *   critiques: [{ colorScheme: 'Red', start: 4, length: 3, popupOptions: {
   *     brandingTextResourceId: '', subtitleResourceId: '', titleResourceId: '',
   *     suggestions: ['the'],
   *   } }],
   * });
   * await context.sync();
   * console.log(ids.value);
   * ```
   */
  insertAnnotations(annotations: AnnotationSet): ClientResult<string[]> {
    return insertAnnotations(
      this.context,
      (action) => this.enqueue(action),
      `${this.path.label}.insertAnnotations`,
      () => this.#handle(),
      annotations
    );
  }

  /** The annotations on this paragraph, in text order. Load the collection before you read it. */
  getAnnotations(): AnnotationCollection {
    this.requireUsablePath();
    return AnnotationCollection.of(this.context, `${this.path.label}.getAnnotations()`, this.path);
  }

  /** Start a new independent bullet list with this paragraph. Sync before using the returned list. */
  startNewList(): List {
    const target = `${this.path.label}.startNewList`;
    const created = List.promised(this.context, target, false);
    this.commandCreating(
      created,
      target,
      () => ({ op: 'startNewList', paragraph: this.#handle() }),
      (value) => {
        created.hydrateAddress({ kind: 'handle', handle: hydratedHandle(value, target) });
      }
    );
    return created;
  }

  /** Join an existing list at a zero-based nesting level. */
  attachToList(listId: number, level: number): List {
    const target = `${this.path.label}.attachToList`;
    if (
      !Number.isSafeInteger(listId) ||
      listId <= 0 ||
      !Number.isInteger(level) ||
      level < 0 ||
      level > 8
    ) {
      fail({ code: 'InvalidArgument', target });
    }
    const joined = List.promised(this.context, target, false);
    this.commandCreating(
      joined,
      target,
      () => ({ op: 'attachToList', paragraph: this.#handle(), listId, level }),
      (value) => {
        joined.hydrateAddress({ kind: 'handle', handle: hydratedHandle(value, target) });
      }
    );
    return joined;
  }

  /** Remove numbering while preserving the paragraph's text and other formatting. */
  detachFromList(): void {
    const target = `${this.path.label}.detachFromList`;
    this.commandAnswering(
      target,
      () => ({ op: 'detachFromList', paragraph: this.#handle() }),
      (value) => {
        hydratedApplied(value, target);
      }
    );
  }

  /** Where this paragraph sits in its list. Reading `level` on a paragraph in none refuses. */
  get listItem(): ListItem {
    this.#listItem ??= ListItem.of(this.context, `${this.path.label}.listItem`, this.path);
    return this.#listItem;
  }

  /** Empty this paragraph's text, leaving the paragraph itself where it is. */
  clear(): void {
    this.commandDiscarding('clear', () => ({
      op: 'replaceSpan',
      span: { paragraph: this.#handle() },
      text: '',
    }));
  }

  /**
   * Remove this paragraph and everything in it.
   *
   * With `document.changeTrackingMode = 'TrackMineOnly'`, this records a tracked deletion of the
   * paragraph's text and its paragraph mark. Accepting it removes the paragraph; rejecting it
   * restores the paragraph.
   *
   * A body, note, or text box that ends with a table keeps the empty paragraph after it: deleting
   * that paragraph without tracking refuses with `NotSupported` (`edit.operation-unsupported`).
   * Clear it instead.
   *
   * A body, note, comment, text box, or table cell keeps at least one paragraph. Deleting its last
   * paragraph without tracking refuses with `NotSupported` (`edit.content-required`). Clear it
   * instead. The first paragraph of a footnote or endnote holds its reference number, and deleting
   * that paragraph removes the number too.
   *
   * In a browser editor in suggesting mode, this proposes the deletion as the editor's author, even
   * when `changeTrackingMode` is `Off`. A paragraph that this author proposed leaves at once.
   *
   * A tracked deletion refuses with `NotSupported` for the last paragraph of a story, table
   * cell, or content control; a paragraph directly before a table or block content control; a
   * paragraph whose mark ends a section; a paragraph with an inline content control; a
   * paragraph with a complex field boundary whose matching boundary is in another paragraph;
   * and a paragraph that nests inline content more than 64 levels deep. It refuses with
   * `NotImplemented` when the paragraph has your own pending change or another author's pending
   * paragraph mark, formatting, move, or structural change, and when the start of the next
   * paragraph has any pending change. Delete adjacent paragraphs in one sync:
   * a later sync beside your own pending deletion refuses, because the two would review as one
   * decision. A refusal refuses the whole sync.
   */
  delete(): void {
    const target = `${this.path.label}.delete`;
    this.commandAnswering(
      target,
      () => ({ op: 'deleteParagraph', paragraph: this.#handle() }),
      // A permanent deletion answers `applied`; a tracked one answers the struck span.
      (value) => {
        if (value.kind !== 'applied' && value.kind !== 'span')
          fail({ code: 'GeneralException', target });
      }
    );
  }

  /**
   * Write text over this paragraph or at either edge of it. Answers the written text's range.
   *
   * `\n`, `\r`, and `\r\n` in `text` start new paragraphs, tracked with `TrackMineOnly`. See
   * `Range.insertText` for the rules.
   *
   * You can load the returned range in the same sync. Editing it needs a sync first.
   */
  insertText(
    text: string,
    insertLocation:
      | InsertLocation.replace
      | InsertLocation.start
      | InsertLocation.end
      | 'Replace'
      | 'Start'
      | 'End'
  ): Range {
    const target = `${this.path.label}.insertText`;
    const written = insertableTextWithBreaks(text, target);
    const where = paragraphTextLocation(insertLocation, target);
    const created = Range.promised(this.context, target, false);
    this.commandCreating(
      created,
      target,
      () =>
        where === 'Replace'
          ? { op: 'replaceSpan', span: { paragraph: this.#handle() }, text: written }
          : {
              op: 'insertText',
              at: { paragraph: this.#handle(), at: where === 'Start' ? 'start' : 'end' },
              text: written,
            },
      (value) => {
        created.hydrateAddress({ kind: 'span', span: hydratedSpan(value, target) });
      }
    );
    return created;
  }

  /**
   * Insert a rectangular table before or after this paragraph.
   * TrackMineOnly marks rows, cell marks, and values inserted, as `Range.insertTable` does.
   * Sync before configuring the returned table. A table inside a table cell refuses.
   */
  insertTable(
    rowCount: number,
    columnCount: number,
    insertLocation: InsertLocation.before | InsertLocation.after | 'Before' | 'After',
    values?: string[][]
  ): Table {
    const target = `${this.path.label}.insertTable`;
    if (insertLocation !== 'Before' && insertLocation !== 'After')
      fail({ code: 'InvalidArgument', target });
    this.requireUsablePath();
    const { table, plan, settle } = tableInsertion(
      this.context,
      target,
      () => spanRefOf(this.path, 'paragraph'),
      insertLocation,
      rowCount,
      columnCount,
      values
    );
    this.commandCreating(table, target, plan, settle);
    return table;
  }

  /**
   * Add a paragraph beside this one. Answers the new paragraph.
   * You can load the returned paragraph in the same sync. Editing it needs a sync first.
   */
  insertParagraph(paragraphText: string, insertLocation: 'Before' | 'After'): Paragraph {
    const target = `${this.path.label}.insertParagraph`;
    const written = insertableText(paragraphText, target);
    const where = besideLocation(insertLocation, target);
    const created = Paragraph.promised(this.context, target, false);
    this.commandCreating(
      created,
      target,
      () => ({
        op: 'insertParagraph',
        anchor: { paragraph: this.#handle() },
        where: where === 'Before' ? 'before' : 'after',
        text: written,
      }),
      (value) => {
        if (value.kind !== 'handle') fail({ code: 'GeneralException', target });
        created.hydrateAddress({ kind: 'handle', handle: value.handle });
      }
    );
    return created;
  }

  /**
   * Break this paragraph at every occurrence of any delimiter.
   *
   * Answers one range per resulting paragraph, in reading order, INCLUDING the piece that keeps
   * this paragraph's identity — so a caller can read back what each piece became without having to
   * work out which of them is the original. The collection is filled by the split itself: there is
   * no second read, because a second read would describe the document the split had already made.
   *
   * With `TrackMineOnly`, each new paragraph mark is a tracked insertion, and reject joins the
   * pieces again. A tracked split keeps its delimiters: `trimDelimiters` set to `true` refuses
   * with `NotSupported` when a delimiter is found, and nothing changes.
   */
  split(delimiters: string[], trimDelimiters?: boolean, trimSpacing?: boolean): RangeCollection {
    const target = `${this.path.label}.split`;
    const chosen = requireDelimiters(delimiters, target);
    const dropDelimiters = requireFlag(trimDelimiters, `${target}.trimDelimiters`);
    const dropSpacing = requireFlag(trimSpacing, `${target}.trimSpacing`);
    const pieces = RangeCollection.answered(this.context, target, this.path);
    this.commandAnswering(
      target,
      () => ({
        op: 'splitParagraph',
        paragraph: this.#handle(),
        delimiters: chosen,
        ...(dropDelimiters ? { trimDelimiters: true } : {}),
        ...(dropSpacing ? { trimSpacing: true } : {}),
      }),
      (value) => {
        pieces.fill(value, target);
      }
    );
    return pieces;
  }

  /** @internal Plan the read this object's `load(...)` asked for. */
  protected override onLoad(request: ResolvedLoadOptions): void {
    const selected = this.selection(request, ['text', 'uniqueLocalId', ...FORMAT_FIELDS]);
    if (selected.includes('text')) {
      this.loadTextInto('text', () => ({
        op: 'getText',
        target: this.#handle(),
        projection: this.revisionTextView(),
      }));
    }
    if (selected.includes('uniqueLocalId')) {
      this.loadTextInto('uniqueLocalId', () => ({
        op: 'getParagraphId',
        paragraph: this.#handle(),
      }));
    }
    const format = FORMAT_FIELDS.filter((field) => selected.includes(field));
    if (format.length === 0) return;
    // ONE read for however many of them were asked for: they all come out of the same `w:pPr`, so
    // a read each would send several operations about one element and make the cost of a load
    // depend on how many fields the caller happened to name.
    const label = `${this.path.label}.paragraphFormat`;
    this.read(
      label,
      () => ({ op: 'getParagraphFormat', paragraph: { paragraph: this.#handle() } }),
      (value) => {
        const read = hydratedParagraphFormat(value, label);
        for (const field of format) this.setLoadedProperty(field, read[field]);
      }
    );
  }

  /**
   * Accumulate paragraph-property assignments into ONE write per sync.
   *
   * Same reason as `Font`: a paragraph-property op carries the paragraph's whole authored bag so it
   * can replace the container, and the host refuses a second one in the same batch because it would
   * have been built from the tree the first already changed. The bag is detached when sync captures
   * the queue, so later assignments belong to the next sync.
   */
  #authorFormat(field: FormatField | 'borders', value: unknown): void {
    this.requireUsablePath();
    if (this.#format) {
      this.#format[field] = value;
      return;
    }
    const pending: Record<string, unknown> = { [field]: value };
    this.#format = pending;
    const label = `${this.path.label}.${field}`;
    this.commandAnswering(
      `${this.path.label}.paragraphFormat`,
      () => {
        return {
          op: 'setParagraphFormat',
          paragraph: { paragraph: this.#handle() },
          format: pending,
        };
      },
      (answer) => {
        hydratedApplied(answer, label);
      },
      () => {
        if (this.#format === pending) this.#format = undefined;
      }
    );
  }

  /**
   * Queue one border assignment on this paragraph's pending write.
   *
   * Border assignments keep their order: the host applies them in sequence, where a line style
   * resets the width, so `lineWidth` before `lineStyle` and after it give different results.
   */
  #authorBorder(edge: BorderEdge, field: BorderWritableField, value: unknown): void {
    const assignment = { edge, property: field, value };
    const queued = this.#format?.borders;
    if (Array.isArray(queued)) queued.push(assignment);
    else this.#authorFormat('borders', [assignment]);
  }

  #listAt(label: string): List {
    const found = List.promised(this.context, label, false);
    this.read(
      label,
      () => ({ op: 'getParagraphList', paragraph: this.#handle() }),
      (value) => {
        found.hydrateAddress({ kind: 'handle', handle: hydratedHandle(value, label) });
      }
    );
    return found;
  }

  #handle(): AutomationHandle {
    this.requireAddressable();
    return this.path.handle();
  }
}

/** The paragraph's own paragraph properties, as this model spells them. */
const FORMAT_FIELDS = [
  'style',
  'alignment',
  'firstLineIndent',
  'leftIndent',
  'rightIndent',
  'lineSpacing',
  'lineSpacingRule',
  'spaceBefore',
  'spaceAfter',
  'readingOrder',
] as const;

type FormatField = (typeof FORMAT_FIELDS)[number];

const ALIGNMENTS: readonly ParagraphAlignment[] = [
  'Left',
  'Centered',
  'Right',
  'Justified',
] as const;

/**
 * An alignment a write may name.
 *
 * `Mixed` and `Unknown` are READ answers — "they disagree" and "nothing is stated" — and there is
 * nothing for a write to mean by either. Refusing says so rather than picking a side.
 */
function requireAlignment(value: unknown, target: string): ParagraphAlignment {
  if (!ALIGNMENTS.includes(value as ParagraphAlignment)) {
    fail({ code: 'InvalidArgument', target });
  }
  return value as ParagraphAlignment;
}

/** A direction a write may name. Any other value is refused before anything is sent. */
function requireReadingOrder(value: unknown, target: string): ParagraphReadingOrder {
  if (value !== 'LeftToRight' && value !== 'RightToLeft') {
    fail({ code: 'InvalidArgument', target });
  }
  return value;
}

function requirePoints(value: unknown, target: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail({ code: 'InvalidArgument', target });
  }
  return value;
}

function requireDelimiters(value: unknown, target: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DELIMITERS) {
    fail({ code: 'InvalidArgument', target });
  }
  for (const delimiter of value as unknown[]) {
    if (typeof delimiter !== 'string' || delimiter.length === 0) {
      fail({ code: 'InvalidArgument', target });
    }
  }
  return [...(value as string[])];
}

function requireFlag(value: unknown, target: string): boolean {
  if (value !== undefined && typeof value !== 'boolean') fail({ code: 'InvalidArgument', target });
  return value === true;
}
