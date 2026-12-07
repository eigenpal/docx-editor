/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Tables of contents: the TOC fields of the main body (ECMA-376 Part 1, §17.16.5.68).
//
// A TABLE OF CONTENTS IS ITS FIELD. The heading levels and the other properties are switches of
// the TOC field instruction, read and never executed. A TOC field with `\a` or `\c` lists
// captions. That is a table of figures, so it is not in this collection.
//
// `updatePageNumbers()` rewrites the page number of each row from the pagination the host
// prepares for the batch, and keeps the rows. This API does not build rows: `add()`,
// `markTocEntry()`, and every property write refuse with `NotSupported`.

import {
  ObjectPath,
  fail,
  hydratedSpan,
  hydratedTableOfContents,
  type AutomationHandle,
  type AutomationOperation,
  type ObjectAddress,
  type RequestContext,
  type ResolvedLoadOptions,
} from '../runtime/model-support.ts';
import { HandleCollection, type PromisedItem } from './item-collection.ts';
import { ModelObject } from './model-object.ts';
import { Range } from './range.ts';

/** The properties one read answers. */
const FIELDS = [
  'upperHeadingLevel',
  'lowerHeadingLevel',
  'arePageNumbersIncluded',
  'areBuiltInHeadingStylesUsed',
  'areFieldsUsed',
  'areHyperlinksUsedOnWeb',
  'arePageNumbersHiddenOnWeb',
] as const;

type TableOfContentsField = (typeof FIELDS)[number];

/** Office.js properties this API does not read. Loading one refuses with `NotSupported`. */
const UNSUPPORTED = ['arePageNumbersRightAligned', 'tabLeader', 'tableId'] as const;

/**
 * One table of contents in the main body: a TOC field and its rows.
 *
 * The properties are switches of the TOC field instruction. Load them before you read them.
 * Every property write refuses with `NotSupported`, because this API does not rebuild rows.
 * `arePageNumbersRightAligned`, `tabLeader`, and `tableId` refuse with `NotSupported`.
 *
 * @example
 * ```ts
 * const tables = context.document.tablesOfContents;
 * tables.load('items/upperHeadingLevel,items/lowerHeadingLevel');
 * await context.sync();
 *
 * for (const table of tables.items) table.updatePageNumbers();
 * await context.sync();
 * ```
 *
 * @public
 */
export class TableOfContents extends ModelObject implements PromisedItem {
  #range: Range | undefined;

  /** @internal A table of contents a read has already named. */
  static at(context: RequestContext, label: string, address: ObjectAddress): TableOfContents {
    if (address.kind !== 'handle') fail({ code: 'InvalidObjectPath', target: label });
    return new TableOfContents(context, ObjectPath.of(label, address.handle), false);
  }

  /** @internal A table of contents a queued read will name, or report as nothing. */
  static promised(context: RequestContext, label: string, nullable: boolean): TableOfContents {
    return new TableOfContents(context, ObjectPath.pending(label), nullable);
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

  /** The first heading level the table lists: the start of `\o "n-m"`, or 1. Writes refuse. */
  get upperHeadingLevel(): number {
    return this.loadedProperty<number>('upperHeadingLevel');
  }

  set upperHeadingLevel(_value: number) {
    this.#refuseWrite('upperHeadingLevel');
  }

  /** The last heading level the table lists: the end of `\o "n-m"`, or 9. Writes refuse. */
  get lowerHeadingLevel(): number {
    return this.loadedProperty<number>('lowerHeadingLevel');
  }

  set lowerHeadingLevel(_value: number) {
    this.#refuseWrite('lowerHeadingLevel');
  }

  /** False when the instruction has `\n`, which omits page numbers. Writes refuse. */
  get arePageNumbersIncluded(): boolean {
    return this.loadedProperty<boolean>('arePageNumbersIncluded');
  }

  set arePageNumbersIncluded(_value: boolean) {
    this.#refuseWrite('arePageNumbersIncluded');
  }

  /** True when the instruction has `\o`, which lists heading-style paragraphs. Writes refuse. */
  get areBuiltInHeadingStylesUsed(): boolean {
    return this.loadedProperty<boolean>('areBuiltInHeadingStylesUsed');
  }

  set areBuiltInHeadingStylesUsed(_value: boolean) {
    this.#refuseWrite('areBuiltInHeadingStylesUsed');
  }

  /** True when the instruction has `\f`, which lists TC field entries. Writes refuse. */
  get areFieldsUsed(): boolean {
    return this.loadedProperty<boolean>('areFieldsUsed');
  }

  set areFieldsUsed(_value: boolean) {
    this.#refuseWrite('areFieldsUsed');
  }

  /** True when the instruction has `\h`, which makes the entries hyperlinks. Writes refuse. */
  get areHyperlinksUsedOnWeb(): boolean {
    return this.loadedProperty<boolean>('areHyperlinksUsedOnWeb');
  }

  set areHyperlinksUsedOnWeb(_value: boolean) {
    this.#refuseWrite('areHyperlinksUsedOnWeb');
  }

  /** True when the instruction has `\z`, which hides page numbers in web view. Writes refuse. */
  get arePageNumbersHiddenOnWeb(): boolean {
    return this.loadedProperty<boolean>('arePageNumbersHiddenOnWeb');
  }

  set arePageNumbersHiddenOnWeb(_value: boolean) {
    this.#refuseWrite('arePageNumbersHiddenOnWeb');
  }

  /** Not supported: the engine does not read row tab stops. Throws `NotSupported`. */
  get arePageNumbersRightAligned(): boolean {
    return fail({ code: 'NotSupported', target: `${this.path.label}.arePageNumbersRightAligned` });
  }

  set arePageNumbersRightAligned(_value: boolean) {
    this.#refuseWrite('arePageNumbersRightAligned');
  }

  /** Not supported: the engine does not read row tab leaders. Throws `NotSupported`. */
  get tabLeader(): 'Dashes' | 'Dots' | 'Heavy' | 'Lines' | 'MiddleDot' | 'Spaces' {
    return fail({ code: 'NotSupported', target: `${this.path.label}.tabLeader` });
  }

  set tabLeader(_value: 'Dashes' | 'Dots' | 'Heavy' | 'Lines' | 'MiddleDot' | 'Spaces') {
    this.#refuseWrite('tabLeader');
  }

  /** Not supported: read `areFieldsUsed` for the `\f` switch. Throws `NotSupported`. */
  get tableId(): string {
    return fail({ code: 'NotSupported', target: `${this.path.label}.tableId` });
  }

  set tableId(_value: string) {
    this.#refuseWrite('tableId');
  }

  /**
   * The paragraphs of the table: from the paragraph of its field begin to the paragraph of its
   * field end, as whole paragraphs.
   */
  get range(): Range {
    this.#range ??= this.#rangeAt(`${this.path.label}.range`);
    return this.#range;
  }

  /** Not supported: this API does not rebuild rows. Throws `NotSupported`. */
  set(_properties: unknown): void {
    fail({ code: 'NotSupported', target: `${this.path.label}.set` });
  }

  /**
   * Delete the table: its field, its rows, and its table of contents content control. The
   * headings stay. Refused under `TrackMineOnly` with `NotSupported`, and in a locked or
   * data-bound content control with `InvalidArgument`.
   *
   * @example
   * ```ts
   * const tables = context.document.tablesOfContents;
   * tables.load('items');
   * await context.sync();
   *
   * tables.items[0]?.delete();
   * await context.sync();
   * ```
   */
  delete(): void {
    this.requireUsablePath();
    this.command('delete', () => ({
      op: 'deleteTableOfContents',
      tableOfContents: this.#handle(),
    }));
  }

  /**
   * Rewrite the page number of each row from the pages the host lays out for this sync. The rows
   * stay, so a table with no rows stays empty. A row whose heading the engine cannot find keeps
   * its number. The update reads the layout from before the sync; if the new numbers move
   * headings to other pages, call it again in a new sync. Sync other edits first: other page
   * updates can share the sync, and any other edit refuses with `ConflictingChanges`. Refused
   * with `NotSupported` when the host has no pagination, when the instruction has switches the
   * engine cannot read or `\n` with a level range, and under `TrackMineOnly`.
   *
   * @example
   * ```ts
   * const tables = context.document.tablesOfContents;
   * tables.load('items');
   * await context.sync();
   *
   * for (const table of tables.items) table.updatePageNumbers();
   * await context.sync();
   * ```
   */
  updatePageNumbers(): void {
    this.requireUsablePath();
    this.command('updatePageNumbers', () => ({
      op: 'updateTableOfContentsPageNumbers',
      tableOfContents: this.#handle(),
    }));
  }

  /** @internal Plan the read this object's `load(...)` asked for. */
  protected override onLoad(request: ResolvedLoadOptions): void {
    for (const name of UNSUPPORTED)
      if (request.select.includes(name))
        fail({ code: 'NotSupported', target: `${this.path.label}.${name}` });
    const selected = this.selection(request, FIELDS) as readonly TableOfContentsField[];
    if (selected.length === 0) return;
    const label = `${this.path.label}.properties`;
    this.read(
      label,
      () => ({ op: 'getTableOfContents', tableOfContents: this.#handle() }),
      (value) => {
        const read = hydratedTableOfContents(value, label);
        for (const field of selected) this.setLoadedProperty(field, read[field]);
      }
    );
  }

  #refuseWrite(name: string): never {
    return fail({ code: 'NotSupported', target: `${this.path.label}.${name}` });
  }

  #rangeAt(label: string): Range {
    const found = Range.promised(this.context, label, false);
    this.read(
      label,
      () => ({ op: 'getTableOfContentsRange', tableOfContents: this.#handle() }),
      (value) => {
        found.hydrateAddress({ kind: 'span', span: hydratedSpan(value, label) });
      }
    );
    return found;
  }

  #handle(): AutomationHandle {
    this.requireAddressable();
    return this.path.handle();
  }
}

/**
 * The tables of contents of the main body, in document order, as of the batch that loaded them.
 *
 * Like every collection here, `items` is the loaded answer rather than a live view. `add()` and
 * `markTocEntry()` refuse with `NotSupported`: this API does not build table of contents rows.
 *
 * @public
 */
export class TableOfContentsCollection extends HandleCollection<TableOfContents> {
  readonly #plan: () => AutomationOperation;

  /** @internal The tables of contents of the document `owner` addresses. */
  static of(
    context: RequestContext,
    label: string,
    owner: ObjectPath,
    plan: () => AutomationOperation
  ): TableOfContentsCollection {
    return new TableOfContentsCollection(context, ObjectPath.derived(label, owner), plan);
  }

  private constructor(context: RequestContext, path: ObjectPath, plan: () => AutomationOperation) {
    super(context, path);
    this.#plan = plan;
  }

  /**
   * Not supported: this API does not build table of contents rows. Throws `NotSupported`.
   * Insert a TOC field with `Range.insertField`, then refresh it in the editor.
   */
  add(_range: Range, _tableOfContentsOptions?: unknown): TableOfContents {
    return fail({ code: 'NotSupported', target: `${this.path.label}.add` });
  }

  /** Not supported: this API does not write TC fields. Throws `NotSupported`. */
  markTocEntry(_range: Range, _markEntryOptions?: unknown): Range {
    return fail({ code: 'NotSupported', target: `${this.path.label}.markTocEntry` });
  }

  /** @internal The read that answers this collection's members. */
  protected listing(): AutomationOperation {
    return this.#plan();
  }

  /** @internal Build one member from an address the listing answered. */
  protected itemAt(label: string, address: ObjectAddress): TableOfContents {
    return TableOfContents.at(this.context, label, address);
  }

  /** @internal A member an edge accessor named before the sync that finds it. */
  protected promised(label: string, nullable: boolean): TableOfContents & PromisedItem {
    return TableOfContents.promised(this.context, label, nullable);
  }
}
