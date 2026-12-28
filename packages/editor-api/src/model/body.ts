/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A story: the main body of a document, and everything in it in reading order.
//
// ITS PARAGRAPHS ARE THE DOCUMENT'S, NOT THE TOP LEVEL'S. A paragraph inside a table cell — or
// inside a table inside a cell, or inside a block-level content control — is an ordinary editable
// paragraph, and the Office.js paragraph collection contains it. So does this one. A collection
// that listed only the body's direct children would answer a smaller document than the one on
// screen.
//
// `clear()` LEAVES ONE EMPTY PARAGRAPH, because a `w:body` with no paragraph at all is not what
// an editor produces when a reader selects everything and presses delete. A body that ALREADY holds
// no paragraph has nothing to clear and says so (`InvalidArgument`) rather than inventing a block:
// creating a paragraph in a story that has none is a different operation from editing one, and this
// slice does not implement it.

import { ShapeCollection } from './shapes.ts';
import { NoteItemCollection } from './notes.ts';
import { InsertLocation } from './editing-enums.ts';
import { FieldCollection } from './fields.ts';
import { InlinePictureCollection } from './pictures.ts';
import { Table, TableCollection, tableInsertion } from './tables.ts';
import {
  ObjectPath,
  fail,
  hydratedSpan,
  hydratedStyle,
  internalsOf,
  type AutomationHandle,
  type ObjectAddress,
  type RequestContext,
  type ResolvedLoadOptions,
} from '../runtime/model-support.ts';
import { BookmarkCollection } from './bookmarks.ts';
import { ParagraphCollection, RangeCollection } from './collections.ts';
import { ContentControlCollection } from './content-controls.ts';
import { ListCollection } from './lists.ts';
import { CommentCollection, RevisionCollection } from './review.ts';
import { requireStyleName, spanRefOf } from './addressing.ts';
import { Font } from './font.ts';
import {
  bodyParagraphLocation,
  bodyTextLocation,
  insertableText,
  insertableTextWithBreaks,
} from './locations.ts';
import { ModelObject } from './model-object.ts';
import { Paragraph } from './paragraph.ts';
import { Range } from './range.ts';
import { searchOptions, type SearchOptions } from './search-options.ts';

/**
 * A story: the main body of a document, a header or footer variant, or a note's body — and
 * everything in it in reading order.
 *
 * Its paragraphs are the DOCUMENT'S, not just the top level's. A paragraph inside a table cell,
 * or inside a table inside a cell, or inside a block-level content control, is an ordinary
 * editable paragraph and appears here, exactly as it does in the Office.js paragraph collection. A
 * collection listing only direct children would describe a smaller document than the one on
 * screen.
 *
 * {@link Body.clear} leaves one empty paragraph, matching what an editor produces when a reader
 * selects everything and deletes. A body that already holds no paragraph reports
 * `InvalidArgument` rather than inventing a block.
 *
 * @public
 */
export class Body extends ModelObject {
  #footnotes: NoteItemCollection | undefined;
  #endnotes: NoteItemCollection | undefined;
  /** Footnotes referenced within this body, in reference order. */
  get footnotes(): NoteItemCollection {
    return (this.#footnotes ??= NoteItemCollection.of(
      this.context,
      `${this.path.label}.footnotes`,
      this.path,
      () => ({
        op: 'getNotes',
        document: this.internals.roots().document,
        scope: this.#handle(),
        noteKind: 'footnote',
      })
    ));
  }

  /** Endnotes referenced within this body, in reference order. */
  get endnotes(): NoteItemCollection {
    return (this.#endnotes ??= NoteItemCollection.of(
      this.context,
      `${this.path.label}.endnotes`,
      this.path,
      () => ({
        op: 'getNotes',
        document: this.internals.roots().document,
        scope: this.#handle(),
        noteKind: 'endnote',
      })
    ));
  }

  #tables: TableCollection | undefined;
  #fields: FieldCollection | undefined;
  #inlinePictures: InlinePictureCollection | undefined;
  #shapes: ShapeCollection | undefined;
  #paragraphs: ParagraphCollection | undefined;
  #bookmarks: BookmarkCollection | undefined;
  #font: Font | undefined;
  #lists: ListCollection | undefined;
  #contentControls: ContentControlCollection | undefined;
  #revisions: RevisionCollection | undefined;

  /** @internal The main story of the document this context is running against. */
  static main(context: RequestContext, label: string): Body {
    return new Body(context, ObjectPath.of(label, internalsOf(context).roots().body));
  }

  /**
   * @internal A story a read will name: a header or footer variant, or a note's body.
   *
   * The OWNER queues that read — a section, a note — because a pending object cannot address the
   * document yet, and it is the owner that can. Like every object a batch produces in this runtime,
   * the story is addressable from the next batch on.
   */
  static promisedStory(context: RequestContext, label: string): Body {
    return new Body(context, ObjectPath.pending(label));
  }

  /** @internal Bind this story to the handle the owner's read answered. */
  hydrateAddress(address: ObjectAddress): void {
    if (address.kind === 'handle') this.path.resolveTo(address.handle);
    else this.path.resolveNull();
  }

  private constructor(context: RequestContext, path: ObjectPath) {
    super(context, path);
  }

  /**
   * The whole story's text.
   *
   * Its paragraphs joined by a carriage return — one paragraph mark each — which is the separator
   * the Office.js text property uses, so a caller counting characters counts what Office.js counts.
   */
  get text(): string {
    return this.loadedProperty<string>('text');
  }

  /** Every paragraph in this story in reading order, at every depth. */
  get paragraphs(): ParagraphCollection {
    this.#paragraphs ??= this.paragraphsUnder(`${this.path.label}.paragraphs`);
    return this.#paragraphs;
  }

  /**
   * Every bookmark declared in this story, in document order.
   *
   * This is story-scoped: `document.body.bookmarks` covers only the main body story. A header,
   * footer or note body answers its own bookmarks through that body's accessor; this collection
   * does not aggregate bookmarks from other stories.
   *
   * @docxEditorExtension
   */
  get bookmarks(): BookmarkCollection {
    const handle = this.#handle();
    this.#bookmarks ??= BookmarkCollection.of(
      this.context,
      `${this.path.label}.bookmarks`,
      this.path,
      () => ({ op: 'getBookmarks', scope: { body: handle } })
    );
    return this.#bookmarks;
  }

  /** The character formatting of the whole story: what all of it agrees on, and what a write sets. */
  get font(): Font {
    this.#font ??= Font.of(this.context, `${this.path.label}.font`, this.path, 'body');
    return this.#font;
  }

  /**
   * @internal A collection over this story under another name.
   *
   * `document.paragraphs` is the main story's paragraphs, and it is its OWN object: loading it must
   * not quietly load `document.body.paragraphs` too, and an error about it should say which of the
   * two the consumer wrote.
   */
  paragraphsUnder(label: string): ParagraphCollection {
    return ParagraphCollection.of(this.context, label, this.path);
  }

  /**
   * The paragraph style, by the name a reader sees in the styles gallery.
   *
   * Reading answers the name every paragraph in the story agrees on, and `null` where they do not or
   * where no paragraph style name writes back to their style. Writing applies it to all of them, and
   * a name the document does not already define is refused rather than created — a minted style
   * would report itself applied while the text stayed exactly as it looked.
   *
   * List the names you can write with `context.document.getStyles()`, and assign the `nameLocal`
   * of a style whose `type` is `Paragraph`; character, table, and list names are refused.
   * A name read is always one that writes back to the same style. `null` means there is no such
   * name: write a listed name instead.
   */
  get style(): string {
    return this.loadedProperty<string>('style');
  }

  set style(value: string) {
    const target = `${this.path.label}.style`;
    const name = requireStyleName(value, target);
    this.requireAddressable();
    this.command('style', () => ({ op: 'setStyle', span: spanRefOf(this.path, 'body'), name }));
  }

  /** Every list this story holds, in the order their numbers first appear. */
  get lists(): ListCollection {
    this.#lists ??= ListCollection.of(
      this.context,
      `${this.path.label}.lists`,
      this.path,
      this.#handle()
    );
    return this.#lists;
  }

  /**
   * The content controls this story holds, in document order — the OUTERMOST ones.
   *
   * A control inside another is reached through the control that holds it, because a flat list of
   * a story's controls makes a field and the group wrapping it look like siblings.
   */
  get contentControls(): ContentControlCollection {
    this.#contentControls ??= ContentControlCollection.of(
      this.context,
      `${this.path.label}.contentControls`,
      this.path,
      { body: this.#handle() }
    );
    return this.#contentControls;
  }

  /** The comments anchored in this story, in document order. Replies hang off the comment. */
  getComments(): CommentCollection {
    const target = `${this.path.label}.getComments`;
    const handle = this.#handle();
    return CommentCollection.of(this.context, target, this.path, () => ({
      op: 'getComments',
      scope: { body: handle },
    }));
  }

  /**
   * The tracked changes in this story that this API can publish as typed objects, in document order.
   *
   * DocxEditor's own accessor: upstream reaches revisions from the document, and this story-scoped
   * collection is what makes a header's, footer's, or note's changes reachable at all. Recorded in
   * `compat/manifest.json`. `items` may omit a structural card with no single type; collection-wide decisions still
   * resolve every store-resolvable revision in this story.
   *
   * @docxEditorExtension
   */
  get revisions(): RevisionCollection {
    this.#revisions ??= RevisionCollection.of(
      this.context,
      `${this.path.label}.revisions`,
      this.path,
      () => this.#handle()
    );
    return this.#revisions;
  }

  /** The whole body or one edge. Await sync before addressing the returned range. */
  getRange(
    rangeLocation: 'Whole' | 'Content' | 'Start' | 'End' | 'Before' | 'After' = 'Whole'
  ): Range {
    const target = `${this.path.label}.getRange`;
    this.requireUsablePath();
    const range = Range.promised(this.context, target, false);
    this.read(
      target,
      () => ({ op: 'getRange', span: { body: this.path.handle() }, location: rangeLocation }),
      (value) => {
        range.hydrateAddress({ kind: 'span', span: hydratedSpan(value, target) });
      }
    );
    return range;
  }

  /** Every occurrence of `searchText` in this story, as ranges, in reading order. */
  search(searchText: string, options?: SearchOptions): RangeCollection {
    const target = `${this.path.label}.search`;
    if (typeof searchText !== 'string') fail({ code: 'InvalidArgument', target });
    const selected = searchOptions(options, target);
    const handle = this.#handle();
    return RangeCollection.of(this.context, target, this.path, () => ({
      op: 'search',
      scope: { body: handle },
      text: searchText,
      options: {
        ...(selected ?? {}),
        projection: this.revisionTextView(),
      },
    }));
  }

  /**
   * Empty the story, leaving one empty paragraph behind.
   *
   * In a browser editor in suggesting mode, this proposes the removal as the editor's author:
   * accept empties the story, and reject restores it. A section break or a block content
   * control stays, and accept then also keeps an empty paragraph before the control and at the
   * end. A body that holds a table refuses with `NotSupported`
   * (`edit.tracked-structure-unsupported`), unless the author proposed the whole table.
   */
  clear(): void {
    const handle = this.#handle();
    this.commandDiscarding('clear', () => ({
      op: 'replaceSpan',
      span: { body: handle },
      text: '',
    }));
  }

  /**
   * Write text over the whole story, or at either edge of it. Answers the text's own range.
   *
   * `\n`, `\r`, and `\r\n` in `text` start new paragraphs, tracked with `TrackMineOnly` at
   * `Start` and `End`. See `Range.insertText` for the rules.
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
    const where = bodyTextLocation(insertLocation, target);
    this.requireUsablePath();
    const created = Range.promised(this.context, target, false);
    this.commandCreating(
      created,
      target,
      () =>
        where === 'Replace'
          ? { op: 'replaceSpan', span: { body: this.#handle() }, text: written }
          : {
              op: 'insertText',
              at: { body: this.#handle(), at: where === 'Start' ? 'start' : 'end' },
              text: written,
            },
      (value) => {
        created.hydrateAddress({ kind: 'span', span: hydratedSpan(value, target) });
      }
    );
    return created;
  }

  /**
   * Replace the whole document with the DOCX file in `base64File`. Answers the new body's range.
   *
   * Only `Replace` on the main body is supported: the file's body, headers, footers, styles,
   * comments, and tracked changes replace this document's as one undoable edit, and a
   * collaboration session shares it as an ordinary edit. `Start` and `End` refuse with
   * `NotSupported`, and so does a header, footer, or note body. Must be the only write in its
   * sync. Refused while `changeTrackingMode` tracks changes, because the replacement records
   * no revisions. Refused with `NotImplemented` when the document holds a locked or data-bound
   * content control, as every other write that would overwrite one is.
   *
   * Invalid base64 or a file that is not a DOCX package refuses with `InvalidArgument`. Every
   * refusal leaves the document and its undo history unchanged.
   *
   * You can load the returned range in the same sync. Objects read before the replacement can
   * refuse with `InvalidObjectPath` afterward when their content is gone: read them again.
   *
   * @example
   * ```ts
   * const range = context.document.body.insertFileFromBase64(docxBase64, 'Replace');
   * range.load('text');
   * await context.sync();
   * ```
   */
  insertFileFromBase64(
    base64File: string,
    insertLocation:
      | InsertLocation.replace
      | InsertLocation.start
      | InsertLocation.end
      | 'Replace'
      | 'Start'
      | 'End'
  ): Range {
    const target = `${this.path.label}.insertFileFromBase64`;
    this.requireUsablePath();
    const created = Range.promised(this.context, target, false);
    this.commandCreating(
      created,
      target,
      () => {
        if (typeof base64File !== 'string' || base64File.length === 0)
          fail({ code: 'InvalidArgument', target });
        if (bodyTextLocation(insertLocation, target) !== 'Replace')
          fail({ code: 'NotSupported', target });
        // The main body only: a header, footer, or note body is not the whole document.
        if (this.path.handle().ref !== this.internals.roots().body.ref)
          fail({ code: 'NotSupported', target });
        return { op: 'replaceDocumentFromBase64', base64: base64File };
      },
      (value) => {
        created.hydrateAddress({ kind: 'span', span: hydratedSpan(value, target) });
      }
    );
    return created;
  }

  /**
   * Add a paragraph at the start or the end of the story. Answers the new paragraph.
   * You can load the returned paragraph in the same sync. Editing it needs a sync first.
   */
  insertParagraph(
    paragraphText: string,
    insertLocation: InsertLocation.start | InsertLocation.end | 'Start' | 'End'
  ): Paragraph {
    const target = `${this.path.label}.insertParagraph`;
    const written = insertableText(paragraphText, target);
    const where = bodyParagraphLocation(insertLocation, target);
    const handle = this.#handle();
    const created = Paragraph.promised(this.context, target, false);
    this.commandCreating(
      created,
      target,
      () => ({
        op: 'insertParagraph',
        anchor: { body: handle, at: where === 'Start' ? 'first' : 'last' },
        where: where === 'Start' ? 'before' : 'after',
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
   * Insert a rectangular table at the start or the end of this body.
   * TrackMineOnly marks rows, cell marks, and values inserted, as `Range.insertTable` does.
   * Sync before configuring the returned table. A table inside a table cell refuses.
   */
  insertTable(
    rowCount: number,
    columnCount: number,
    insertLocation: InsertLocation.start | InsertLocation.end | 'Start' | 'End',
    values?: string[][]
  ): Table {
    const target = `${this.path.label}.insertTable`;
    if (insertLocation !== 'Start' && insertLocation !== 'End')
      fail({ code: 'InvalidArgument', target });
    this.requireUsablePath();
    const { table, plan, settle } = tableInsertion(
      this.context,
      target,
      () => ({ body: this.#handle() }),
      insertLocation === 'Start' ? 'Before' : 'After',
      rowCount,
      columnCount,
      values
    );
    this.commandCreating(table, target, plan, settle);
    return table;
  }

  /** @internal Plan the read this object's `load(...)` asked for. */
  protected override onLoad(request: ResolvedLoadOptions): void {
    const selected = this.selection(request, ['text', 'style']);
    if (selected.includes('text')) {
      this.loadTextInto('text', () => ({
        op: 'getText',
        target: this.#handle(),
        projection: this.revisionTextView(),
      }));
    }
    if (selected.includes('style')) this.#loadStyle();
  }

  #loadStyle(): void {
    const label = `${this.path.label}.style`;
    this.requireUsablePath();
    this.read(
      label,
      () => ({ op: 'getStyle', span: spanRefOf(this.path, 'body') }),
      (value) => {
        this.setLoadedProperty('style', hydratedStyle(value, label));
      }
    );
  }

  /** Fields within this body. */
  get fields(): FieldCollection {
    this.requireUsablePath();
    return (this.#fields ??= FieldCollection.of(
      this.context,
      `${this.path.label}.fields`,
      this.path,
      'body'
    ));
  }
  /** Inline pictures within this body. */
  get inlinePictures(): InlinePictureCollection {
    this.requireUsablePath();
    return (this.#inlinePictures ??= InlinePictureCollection.of(
      this.context,
      `${this.path.label}.inlinePictures`,
      this.path,
      'body'
    ));
  }

  /** Floating and inline shapes in this body, such as text boxes and pictures. */
  get shapes(): ShapeCollection {
    this.requireUsablePath();
    return (this.#shapes ??= ShapeCollection.of(
      this.context,
      `${this.path.label}.shapes`,
      this.path,
      'body'
    ));
  }

  /** Top-level tables within this body or table cell. */
  get tables(): TableCollection {
    this.requireUsablePath();
    return (this.#tables ??= TableCollection.over(
      this.context,
      `${this.path.label}.tables`,
      this.path,
      () => ({
        body: this.#handle(),
      })
    ));
  }

  #handle(): AutomationHandle {
    this.requireAddressable();
    return this.path.handle();
  }
}
