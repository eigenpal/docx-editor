/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The document: the root everything else is reached from.
//
// It is deliberately thin. A document in this API is not a bag of content — it is the thing that has
// stories, and this slice publishes one of them (`body`) plus the main story's paragraphs as a
// convenience, because `document.paragraphs` is how source-compatible code walks a document.
//

import {
  ObjectPath,
  fail,
  hydratedApplied,
  hydratedFlag,
  hydratedNumber,
  hydratedSpans,
  internalsOf,
  type RequestContext,
  type ResolvedLoadOptions,
} from '../runtime/model-support.ts';
import { DocumentProperties } from './document-properties.ts';
import { Body } from './body.ts';
import type { ParagraphCollection } from './collections.ts';
import { ContentControlCollection } from './content-controls.ts';
import { ModelObject } from './model-object.ts';
import { NoteItemCollection } from './notes.ts';
import { CommentCollection, RevisionCollection } from './review.ts';
import { SectionCollection } from './sections.ts';
import { StyleCollection } from './styles.ts';
import { TableOfContentsCollection } from './tables-of-contents.ts';
import { Range } from './range.ts';
import { annotationById, type Annotation } from './annotations.ts';

/** Office.js tracking mode names. TrackAll is recognized but currently refused. @public */
export { ChangeTrackingMode } from './editing-enums.ts';
import {
  ChangeTrackingMode,
  RemoveDocInfoType,
  type DocumentCompareOptions,
} from './editing-enums.ts';

/** The document hyphenation settings, by their Office.js member names. */
const HYPHENATION_FIELDS = [
  'autoHyphenation',
  'hyphenateCaps',
  'hyphenationZone',
  'consecutiveHyphensLimit',
] as const;
type HyphenationField = (typeof HYPHENATION_FIELDS)[number];

/**
 * The document: the root every other object is reached from.
 *
 * Deliberately thin. A document here is not a bag of content — it is the thing that HAS stories.
 * It publishes the main story as {@link Document.body}, plus that story's paragraphs directly as
 * `document.paragraphs`, because that is how source-compatible code walks a document.
 *
 * Reached once per {@link RequestContext} and memoized: `context.document` is the same object
 * every time, so a property loaded through one reference reads back through any other.
 *
 * @example
 * ```ts
 * await runtime.run(async (context) => {
 *   const paragraphs = context.document.paragraphs;
 *   paragraphs.load('items');
 *   await context.sync();
 *
 *   for (const paragraph of paragraphs.items) paragraph.load('text');
 *   await context.sync();
 *
 *   for (const paragraph of paragraphs.items) console.log(paragraph.text);
 * });
 * ```
 *
 * The first sync retrieves the collection's items. Once those items are available, the second
 * sync retrieves each paragraph's text.
 *
 * @public
 */
export class Document extends ModelObject {
  #properties: DocumentProperties | undefined;
  #body: Body | undefined;
  #paragraphs: ParagraphCollection | undefined;
  #sections: SectionCollection | undefined;
  #comments: CommentCollection | undefined;
  #revisions: RevisionCollection | undefined;
  #contentControls: ContentControlCollection | undefined;
  #footnotes: NoteItemCollection | undefined;
  #endnotes: NoteItemCollection | undefined;
  #tablesOfContents: TableOfContentsCollection | undefined;
  #hyphenation: Record<string, boolean | number> | undefined;

  /** @internal One per request context; the context memoizes it. */
  static open(context: RequestContext): Document {
    return new Document(context);
  }

  private constructor(context: RequestContext) {
    super(context, ObjectPath.of('document', internalsOf(context).roots().document));
  }

  /**
   * Tracking for this automation runtime. Load 'changeTrackingMode' explicitly before reading.
   * Document.load() keeps an empty default property set across hosts. Assignments take effect at sync.
   * TrackMineOnly tracks this runtime's inline text edits using its configured author.
   * TrackAll is unsupported. Browser tracked writes require the review module; this setting
   * does not change the editor UI mode. Unsupported tracked mutation
   * kinds refuse; the setting is session-local and is not saved as a document-wide policy.
   */
  get changeTrackingMode(): ChangeTrackingMode | 'Off' | 'TrackAll' | 'TrackMineOnly' {
    return this.loadedProperty<ChangeTrackingMode>('changeTrackingMode');
  }

  set changeTrackingMode(mode: ChangeTrackingMode | 'Off' | 'TrackAll' | 'TrackMineOnly') {
    if (!['Off', 'TrackAll', 'TrackMineOnly'].includes(mode))
      fail({ code: 'InvalidArgument', target: 'document.changeTrackingMode' });
    const author = this.internals.author;
    this.enqueue({
      sort: 'write',
      label: 'document.changeTrackingMode',
      plan: () => ({
        op: 'setChangeTrackingMode',
        mode,
        ...(author === undefined ? {} : { author }),
      }),
      settle: () => this.setLoadedProperty('changeTrackingMode', mode),
      // TrackAll refuses at sync, so it must not ride along in a helper's sync unnoticed.
      ...(mode === 'TrackAll' ? {} : { runtimeSetting: true as const }),
    });
  }

  /**
   * Whether the document hyphenates automatically (`w:autoHyphenation`, ECMA-376 Part 1,
   * §17.15.1.10). Load before reading. An assignment takes effect at sync and writes
   * `settings.xml`, so the next layout pass hyphenates or keeps words whole. The settings write
   * has no tracked form: with `TrackMineOnly`, the sync refuses with `NotSupported`.
   */
  get autoHyphenation(): boolean {
    return this.loadedProperty<boolean>('autoHyphenation');
  }
  set autoHyphenation(value: boolean) {
    this.#writeHyphenation('autoHyphenation', value, 'boolean');
  }

  /**
   * Whether words in capital letters hyphenate: the inverse of `w:doNotHyphenateCaps`
   * (§17.15.1.37). True when the document does not state the setting.
   */
  get hyphenateCaps(): boolean {
    return this.loadedProperty<boolean>('hyphenateCaps');
  }
  set hyphenateCaps(value: boolean) {
    this.#writeHyphenation('hyphenateCaps', value, 'boolean');
  }

  /**
   * The hyphenation zone in points (`w:hyphenationZone`, §17.15.1.53). 18 when the document does
   * not state one. A write accepts 0 to 1584 points. After sync, the value rounds to the
   * nearest twip (0.05 point).
   */
  get hyphenationZone(): number {
    return this.loadedProperty<number>('hyphenationZone');
  }
  set hyphenationZone(value: number) {
    this.#writeHyphenation('hyphenationZone', value, 'number');
  }

  /**
   * The maximum number of consecutive lines that end with a hyphen (`w:consecutiveHyphenLimit`,
   * §17.15.1.22). 0 is no limit. A write accepts a whole number from 0 to 32767.
   */
  get consecutiveHyphensLimit(): number {
    return this.loadedProperty<number>('consecutiveHyphensLimit');
  }
  set consecutiveHyphensLimit(value: number) {
    this.#writeHyphenation('consecutiveHyphensLimit', value, 'number');
  }

  /** Assignments in one sync are one settings write. */
  #writeHyphenation(field: HyphenationField, value: unknown, type: 'boolean' | 'number'): void {
    const target = `${this.path.label}.${field}`;
    if (typeof value !== type || (type === 'number' && !Number.isFinite(value)))
      fail({ code: 'InvalidArgument', target });
    const settled = value as boolean | number;
    if (this.#hyphenation) {
      this.#hyphenation[field] = settled;
      return;
    }
    const pending: Record<string, boolean | number> = { [field]: settled };
    this.#hyphenation = pending;
    this.commandAnswering(
      target,
      () => ({ op: 'setHyphenationSettings', values: pending }),
      (answer) => {
        hydratedApplied(answer, target);
        for (const [name, written] of Object.entries(pending)) {
          // ECMA-376 Part 1 §17.15.1.53, w:hyphenationZone (CT_TwipsMeasure).
          // Match the stored twips after validation. The XML writer serializes negative zero as 0.
          const value =
            name === 'hyphenationZone' && typeof written === 'number'
              ? Math.round(written * 20) / 20 || 0
              : written;
          this.setLoadedProperty(name, value);
        }
      },
      () => {
        if (this.#hyphenation === pending) this.#hyphenation = undefined;
      }
    );
  }

  /**
   * The main story.
   *
   * The same proxy every time, like every navigation property in this API: a consumer who loads
   * `document.body` and then reads `document.body.text` is talking about one object, and handing
   * back a fresh proxy per access would put the load on one and the read on another.
   */
  get body(): Body {
    this.#body ??= Body.main(this.context, 'document.body');
    return this.#body;
  }

  /**
   * Remove standard core, extended, and custom document-property parts in one sync.
   * Only DocumentProperties is supported. Tracking and collaboration refuse with NotSupported.
   * This command must be the only write in its sync. It does not anonymize document content.
   */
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
  removeDocumentInformation(removeDocInfoType: string): void {
    this.command(`${this.path.label}.removeDocumentInformation`, () => ({
      op: 'removeDocumentInformation',
      removeDocInfoType,
    }));
  }

  /**
   * Compare this document (the original) with the revised document in `base64File`, and record
   * the differences as tracked changes in this document.
   *
   * Needs the review module (`modules: [reviewModule()]` from `@docx-editor.dev/pro`); without
   * it the sync fails with `NotSupported`. Only `CompareTargetCurrent` is supported. Must be the
   * only write in its sync. Refused in a collaboration session.
   *
   * @example
   * ```ts
   * context.document.compareFromBase64(revisedBase64, { authorName: 'Legal' });
   * await context.sync();
   * ```
   */
  compareFromBase64(base64File: string, documentCompareOptions?: DocumentCompareOptions): void {
    const target = `${this.path.label}.compareFromBase64`;
    const options = documentCompareOptions ?? {};
    this.command('compareFromBase64', () => {
      if (typeof base64File !== 'string' || base64File.length === 0) {
        fail({ code: 'InvalidArgument', target });
      }
      for (const flag of [
        'detectFormatChanges',
        'removeDateAndTime',
        'removePersonalInformation',
        'addToRecentFiles',
        'ignoreAllComparisonWarnings',
      ] as const) {
        if (options[flag] !== undefined && typeof options[flag] !== 'boolean') {
          fail({ code: 'InvalidArgument', target: `${target}.${flag}` });
        }
      }
      if (
        options.compareTarget !== undefined &&
        !['CompareTargetCurrent', 'CompareTargetNew', 'CompareTargetSelected'].includes(
          options.compareTarget
        )
      ) {
        fail({ code: 'InvalidArgument', target: `${target}.compareTarget` });
      }
      if (options.compareTarget !== undefined && options.compareTarget !== 'CompareTargetCurrent') {
        fail({ code: 'NotSupported', target: `${target}.compareTarget` });
      }
      if (options.removePersonalInformation === true) {
        fail({ code: 'NotSupported', target: `${target}.removePersonalInformation` });
      }
      if (options.authorName !== undefined && typeof options.authorName !== 'string') {
        fail({ code: 'InvalidArgument', target: `${target}.authorName` });
      }
      return {
        op: 'compareFromBase64',
        base64: base64File,
        ...(options.authorName === undefined ? {} : { authorName: options.authorName }),
        ...(options.detectFormatChanges === undefined
          ? {}
          : { detectFormatChanges: options.detectFormatChanges }),
        ...(options.removeDateAndTime === undefined
          ? {}
          : { removeDateAndTime: options.removeDateAndTime }),
      };
    });
  }

  /**
   * Refuses with `NotSupported` at the sync: the document model has no file system. Read the
   * file yourself and call {@link Document.compareFromBase64}.
   */
  compare(filePath: string, documentCompareOptions?: DocumentCompareOptions): void {
    const target = `${this.path.label}.compare`;
    void filePath;
    void documentCompareOptions;
    this.command('compare', () => fail({ code: 'NotSupported', target }));
  }

  /** Core document metadata. Reads require load; writes commit at sync. */
  get properties(): DocumentProperties {
    this.#properties ??= DocumentProperties.of(this.context, this.path);
    return this.#properties;
  }

  /**
   * The styles the document defines, of every kind, in the order its styles part writes them.
   * Each call answers a new collection; load it before reading `items`.
   *
   * The list includes character, table, and list styles. The `paragraph.style`, `range.style`,
   * and `body.style` setters accept paragraph style names only and refuse the other kinds, so
   * filter on `type === 'Paragraph'` before assigning a `nameLocal`.
   *
   * @example
   * ```ts
   * const styles = context.document.getStyles();
   * styles.load('items/nameLocal,items/type,items/visibility,items/unhideWhenUsed');
   * await context.sync();
   *
   * // Keep hidden styles that unhide once used, such as heading 2, so they can be applied too.
   * const names = styles.items
   *   .filter((style) => style.type === 'Paragraph' && (style.visibility || style.unhideWhenUsed))
   *   .map((style) => style.nameLocal);
   * ```
   */
  getStyles(): StyleCollection {
    return StyleCollection.of(this.context, `${this.path.label}.getStyles()`, this.path);
  }

  /** The main story's paragraphs, in reading order. */
  get paragraphs(): ParagraphCollection {
    this.#paragraphs ??= this.body.paragraphsUnder('document.paragraphs');
    return this.#paragraphs;
  }

  /**
   * The tables of contents of the main body: its TOC fields, in document order. A TOC field
   * that lists captions (`\a` or `\c`) is a table of figures and is not in this collection.
   */
  get tablesOfContents(): TableOfContentsCollection {
    const document = this.path.handle();
    this.#tablesOfContents ??= TableOfContentsCollection.of(
      this.context,
      'document.tablesOfContents',
      this.path,
      () => ({ op: 'getTablesOfContents', document })
    );
    return this.#tablesOfContents;
  }

  /** The document's sections, in document order. */
  get sections(): SectionCollection {
    const document = this.path.handle();
    this.#sections ??= SectionCollection.of(this.context, 'document.sections', this.path, () => ({
      op: 'getSections',
      document,
    }));
    return this.#sections;
  }

  /** The content controls of the main story, in document order — the outermost ones. */
  get contentControls(): ContentControlCollection {
    this.#contentControls ??= ContentControlCollection.of(
      this.context,
      'document.contentControls',
      this.path,
      { body: this.internals.roots().body }
    );
    return this.#contentControls;
  }

  /** The comments anchored in the main story, in document order. */
  get comments(): CommentCollection {
    this.#comments ??= CommentCollection.of(this.context, 'document.comments', this.path, () => ({
      op: 'getComments',
      scope: { body: this.internals.roots().body },
    }));
    return this.#comments;
  }

  /**
   * The tracked changes of the main-body story that this API can publish as typed objects.
   *
   * A structural card with no single revision type is omitted from `items`, and so are property
   * changes that leave the resolved formatting unchanged.
   * `acceptAll` / `rejectAll` still resolve every store-resolvable revision in the main body
   * and refuse atomically if any `readOnly` or otherwise unsupported revision remains. Header,
   * footer, and note revisions live on those stories' own `Body.revisions` collections.
   */
  get revisions(): RevisionCollection {
    this.#revisions ??= RevisionCollection.of(
      this.context,
      'document.revisions',
      this.path,
      () => this.internals.roots().body
    );
    return this.#revisions;
  }

  /**
   * The document's footnotes, in the order its notes part writes them.
   *
   * Legacy document-wide accessor. Prefer the Office.js-shaped `body.footnotes` accessor.
   *
   * @docxEditorExtension
   */
  get footnotes(): NoteItemCollection {
    const document = this.path.handle();
    this.#footnotes ??= NoteItemCollection.of(
      this.context,
      'document.footnotes',
      this.path,
      () => ({ op: 'getNotes', document, noteKind: 'footnote' })
    );
    return this.#footnotes;
  }

  /**
   * The document's endnotes, in the order its notes part writes them.
   *
   * @docxEditorExtension
   */
  get endnotes(): NoteItemCollection {
    const document = this.path.handle();
    this.#endnotes ??= NoteItemCollection.of(this.context, 'document.endnotes', this.path, () => ({
      op: 'getNotes',
      document,
      noteKind: 'endnote',
    }));
    return this.#endnotes;
  }

  /**
   * Delete the bookmark with this name, compared without case, from whichever story declares
   * it. The text stays. A name no bookmark has changes nothing.
   *
   * @example
   * ```ts
   * context.document.deleteBookmark('Intro');
   * await context.sync();
   * ```
   */
  deleteBookmark(name: string): void {
    const target = `${this.path.label}.deleteBookmark`;
    const document = this.path.handle();
    // Checked when the batch is sent, so a bad name fails `context.sync()`, not the call.
    this.command('deleteBookmark', () => {
      if (typeof name !== 'string') fail({ code: 'InvalidArgument', target });
      return { op: 'deleteBookmark', target: { document, name } };
    });
  }

  /**
   * The range of the bookmark with this name, compared without case. The main text is searched
   * first, then headers, footers and notes. `ItemNotFound` at the sync when no bookmark has the
   * name. For table column bookmarks, text and font operations cover only the included cells.
   * Replacement and deletion of a column range fail with `NotSupported`.
   *
   * @example
   * ```ts
   * const range = context.document.getBookmarkRange('Intro');
   * range.load('text');
   * await context.sync();
   * ```
   */
  getBookmarkRange(name: string): Range {
    return this.#bookmarkRange(name, 'getBookmarkRange', false);
  }

  /** Like {@link Document.getBookmarkRange}, but a missing bookmark answers a null object. */
  getBookmarkRangeOrNullObject(name: string): Range {
    return this.#bookmarkRange(name, 'getBookmarkRangeOrNullObject', true);
  }

  #bookmarkRange(name: string, accessor: string, nullable: boolean): Range {
    const target = `${this.path.label}.${accessor}`;
    const document = this.path.handle();
    const found = Range.promised(this.context, target, nullable);
    this.read(
      target,
      () => {
        if (typeof name !== 'string') fail({ code: 'InvalidArgument', target });
        return { op: 'getBookmarkRangeByName', document, name };
      },
      (value) => {
        const spans = hydratedSpans(value, target);
        const span = spans[0];
        if (!span) {
          if (!nullable) fail({ code: 'ItemNotFound', target });
          found.hydrateNull();
          return;
        }
        found.hydrateAddress({ kind: 'span', span });
      }
    );
    return found;
  }

  /**
   * The proofing annotation with this id, as `Paragraph.insertAnnotations` answered it. A
   * decided annotation is found too, with its `state`. `ItemNotFound` at the sync when this
   * runtime holds no annotation with the id, including one that was deleted or that an edit
   * to its text removed.
   */
  getAnnotationById(id: string): Annotation {
    return annotationById(
      this.context,
      (action) => this.enqueue(action),
      `${this.path.label}.getAnnotationById`,
      id
    );
  }

  /** @internal Plan the read this object's `load(...)` asked for. */
  protected override onLoad(request: ResolvedLoadOptions): void {
    // Keep the default load valid across hosts; tracking requires an explicit property load.
    if (request.select.length === 0) return;
    const selected = this.selection(request, ['changeTrackingMode', ...HYPHENATION_FIELDS]);
    if (selected.includes('changeTrackingMode'))
      this.loadTextInto('changeTrackingMode', () => ({ op: 'getChangeTrackingMode' }));
    for (const setting of HYPHENATION_FIELDS) {
      if (!selected.includes(setting)) continue;
      const label = `${this.path.label}.${setting}`;
      this.read(
        label,
        () => ({ op: 'getHyphenationSetting', setting }),
        (value) =>
          this.setLoadedProperty(
            setting,
            setting === 'autoHyphenation' || setting === 'hyphenateCaps'
              ? hydratedFlag(value, label)
              : hydratedNumber(value, label)
          )
      );
    }
  }
}
